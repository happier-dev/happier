import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1 } from './personalSavedSecretActionsV1.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '../../crypto/accountPqEnrollment.js';
import { openEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '../../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from './savedSecretCatalogV1.js';
import { ACCOUNT_SETTING_MAX_STRING_BYTES } from './catalog/accountSettingBounds.js';
import {
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1,
  SavedSecretResourceContentV1Schema,
  SavedSecretResourceStoredContentV1Schema,
  openSavedSecretResourceStoredContentV1,
  sealSavedSecretResourceStoredContentV1,
  sealSavedSecretResourceRecipientEnvelopesV1,
  prepareSavedSecretResourceUpdateContentV1,
  isHostedWorkerConsentAllowedOnE2eeAccount,
} from './savedSecretResourceContentV1.js';
import {
  SavedSecretResourceContentV1Schema as BrowserSafeSavedSecretResourceContentV1Schema,
  SavedSecretResourceStoredContentV1Schema as BrowserSafeSavedSecretResourceStoredContentV1Schema,
} from './savedSecretResourceContentSchemaV1.js';

const content = Object.freeze({
  v: 1 as const,
  name: 'Production token',
  kind: 'token' as const,
  value: 'secret-value',
});

function deterministicRandomBytes(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index + 1) & 0xff);
}

function sealRawPayload(payload: unknown, resourceDataKey: Uint8Array): string {
  const nonce = deterministicRandomBytes(tweetnacl.secretbox.nonceLength);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const boxed = tweetnacl.secretbox(plaintext, nonce, resourceDataKey);
  const combined = new Uint8Array(nonce.length + boxed.length);
  combined.set(nonce);
  combined.set(boxed, nonce.length);
  return encodeBase64(combined, 'base64');
}

describe('savedSecretResourceContentV1', () => {
  it.each(['plain', 'e2ee'] as const)('carries plain rename data under the owner proof rules and strips it from shared encrypted content (%s)', mode => {
    const resourceId = 'legacy-secret';
    const key = new Uint8Array(32).fill(19);
    const resourceDataKey = new Uint8Array(32).fill(18);
    const options = mode === 'plain' ? { mode } : { mode, resourceDataKey, randomBytes: deterministicRandomBytes };
    const external = { v: 2 as const, name: content.name, kind: content.kind, source: { kind: 'external' as const,
      contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'account', reference: 'locator' } };
    const original = { ...(mode === 'plain' ? content : external), later: { flag: true } };
    if (mode === 'plain') {
      expect(openSavedSecretResourceStoredContentV1({ mode, resourceId,
        storedContent: { t: 'plain', v: { ...external, source: { ...external.source, machineId: 'not-admitted' } } } })).toBeNull();
    }
    const readRaw = (stored: ReturnType<typeof sealSavedSecretResourceStoredContentV1>) => {
      if (stored.t === 'plain') return { content: stored.v, ownerProof: stored.ownerProof };
      const combined = decodeBase64(stored.c, 'base64');
      const opened = tweetnacl.secretbox.open(combined.subarray(24), combined.subarray(0, 24), resourceDataKey);
      if (!opened) throw new Error('Expected stored payload');
      return JSON.parse(new TextDecoder().decode(opened));
    };
    for (const [proof, nextKey, survives, replacesValue] of [
      ['absent', undefined, true, false], ['absent', key, false, false], ['invalid', key, false, false],
      ['valid', key, true, false], ['valid', key, false, true],
    ] as const) {
      const ownerProof = proof === 'valid' ? encodeBase64(hmac(sha256, key, new TextEncoder().encode(
        createCanonicalJsonSigningInput(['happier:saved-secret:content:v1', resourceId, original]))), 'base64url')
        : proof === 'invalid' ? 'malformed' : undefined;
      const storedContent = mode === 'plain' ? { t: 'plain', v: original, ownerProof }
        : { t: 'encrypted', c: sealRawPayload({ v: 1, resourceId, mode, content: original, ownerProof }, resourceDataKey) };
      const ownerKeys = nextKey ? [nextKey] : undefined;
      const prepared = prepareSavedSecretResourceUpdateContentV1({ resourceId, resourceMode: mode,
        accountMode: proof === 'valid' ? 'e2ee' : 'plain', resourceDataKey, storedContent, ownerKeys, nextName: 'Renamed',
        ...(replacesValue ? { nextValue: 'new-value' } : {}) });
      if (!prepared) throw new Error('Expected an update');
      const stored = sealSavedSecretResourceStoredContentV1({ ...options, resourceId, ...prepared, mode, ownerKeys });
      const payload = readRaw(stored);
      expect(payload.content.name).toBe('Renamed');
      expect(payload.content.later).toEqual(mode === 'plain' && survives ? original.later : undefined);
      if (mode === 'plain') {
        const recipient = createStoredReadSchema(SavedSecretResourceStoredContentV1Schema).parse(stored);
        expect(readRaw(recipient).content.later).toBeUndefined();
      }
      const read = openSavedSecretResourceStoredContentV1({ ...options, resourceId, storedContent: stored, ownerKeys });
      expect(read).toEqual(prepared.content);
      if (!read) throw new Error('Expected a projected read');
      const copy = sealSavedSecretResourceStoredContentV1({ ...options, resourceId: 'other-secret', content: read });
      expect(readRaw(copy).content.later).toBeUndefined();
    }
  });

  it('authenticates plain content and lets the owner replace an unavailable value', () => {
    const resourceId = '01020304-0506-4708-8770-54eb82cf831a';
    const ownerKeys = [new Uint8Array(32).fill(19)];
    const options = { resourceId, mode: 'plain' as const };
    const signed = sealSavedSecretResourceStoredContentV1({ ...options, content, ownerKeys });
    expect(signed.t === 'plain' && signed.ownerProof).toEqual(expect.any(String));
    const keylessEdit = sealSavedSecretResourceStoredContentV1({
      ...options, content: { ...content, value: 'keyless edit' },
    });
    expect(openSavedSecretResourceStoredContentV1({ ...options, storedContent: signed, ownerKeys })).toEqual(content);
    expect(openSavedSecretResourceStoredContentV1({
      ...options, storedContent: { ...signed, v: { ...content, value: 'different value' } }, ownerKeys,
    })).toBeNull();
    expect(openSavedSecretResourceStoredContentV1({ ...options, storedContent: keylessEdit, ownerKeys })).toBeNull();
    expect(openSavedSecretResourceStoredContentV1({ ...options, storedContent: keylessEdit })).toMatchObject({ value: 'keyless edit' });
    const replaced = prepareSavedSecretResourceUpdateContentV1({
      resourceId, resourceMode: 'plain', accountMode: 'e2ee', storedContent: keylessEdit, ownerKeys,
      replacement: { name: content.name, kind: content.kind }, nextValue: 'new owner value', toMode: 'plain',
    });
    expect(replaced).toMatchObject({ content: { ...content, value: 'new owner value' }, mode: 'plain' });
    if (!replaced) throw new Error('Expected owner replacement');
    const storedContent = sealSavedSecretResourceStoredContentV1({ ...options, content: replaced.content, ownerKeys });
    expect(openSavedSecretResourceStoredContentV1({ ...options, storedContent, ownerKeys })).toEqual(replaced.content);
  });

  it('authenticates the content of an Account-recognized ID across owner edits and key recovery', () => {
    const resourceId = '01020304-0506-4708-8770-54eb82cf831a';
    const resourceDataKey = new Uint8Array(32).fill(18);
    const original = new Uint8Array(32).fill(19);
    const current = new Uint8Array(32).fill(20);
    const recipient = new Uint8Array(32).fill(21);
    const options = { resourceId, mode: 'e2ee' as const, resourceDataKey };
    const seal = (inner: typeof content | { v: 1; name: string; kind: 'token'; value: string }, ownerKeys?: Uint8Array[]) =>
      sealSavedSecretResourceStoredContentV1({ ...options, content: inner, randomBytes: deterministicRandomBytes,
        ...(ownerKeys ? { ownerKeys } : {}) });
    const data = seal(content, [original]);
    if (data.t !== 'encrypted') throw new Error('Expected encrypted content');
    const combined = decodeBase64(data.c, 'base64');
    const envelope = tweetnacl.secretbox.open(combined.subarray(24), combined.subarray(0, 24), resourceDataKey);
    if (!envelope) throw new Error('Expected an open envelope');
    const payload = JSON.parse(new TextDecoder().decode(envelope));
    const updated = { ...content, name: 'Updated token', value: 'new-value' };
    const replacement = { ...data, c: sealRawPayload({ ...payload, content: updated }, resourceDataKey) };
    const read = (storedContent: unknown, ownerKeys: Uint8Array[]) =>
      openSavedSecretResourceStoredContentV1({ ...options, storedContent, ...{ ownerKeys } });

    expect(read(data, [original])).toEqual(content);
    expect(read(replacement, [original])).toBeNull();
    expect(read(seal(content), [original])).toBeNull();
    expect(read(data, [current, original])).toEqual(content);
    expect(read(seal(updated, [current]), [current, original])).toEqual(updated);
    expect(read(data, [recipient])).toEqual(content);
    expect(read(data, [])).toEqual(content);

    const homeManaged = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content });
    expect(openSavedSecretResourceStoredContentV1({
      resourceId, mode: 'plain', storedContent: homeManaged, ownerKeys: [original],
    })).toBeNull();
    expect(openSavedSecretResourceStoredContentV1({
      resourceId, mode: 'plain', storedContent: homeManaged,
    })).toEqual(content);
  });

  it('preserves the Home census refusal for a fresh Saved Secret key', async () => {
    const row = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
      account: { kind: 'account', accountId: 'secret-owner', firstName: 'Owner', lastName: null, username: null, avatarUrl: null },
      readiness: { status: 'unavailable', reason: 'encryption_inconsistent' }, envelopeStatus: 'stale',
    });
    await expect(sealSavedSecretResourceRecipientEnvelopesV1({
      homeId: 'srv_12345678901234567890123456789012', freshKey: true, recipients: [row],
      resourceDataKey: new Uint8Array(32).fill(18), randomBytes: deterministicRandomBytes,
      purpose: 'saved-secret', actor: { accountId: 'secret-owner' }, admits: () => false,
    })).rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' });
  });

  it('rewraps an owed key only to the independently bound current Account', async () => {
    const recoverySecret = new Uint8Array(32).fill(17);
    const homeId = 'srv_12345678901234567890123456789012';
    const accountId = 'secret-owner';
    const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
    const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
    const proof: { value?: AccountPqEnrollmentV1 } = {};
    await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes: deterministicRandomBytes,
      credentialIsCurrent: async () => true,
      mutate: async request => {
        if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
        const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
        proof.value = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
        return { status: 'enrolled', enrollment: proof.value };
      },
    });
    const row = SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
      account: { kind: 'account', accountId, firstName: 'Owner', lastName: null, username: null, avatarUrl: null },
      readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
      envelopeStatus: 'stale', signedXWingRecipient: proof.value, recipientEd25519Pk: ed25519Pk,
    });
    const dataKey = new Uint8Array(32).fill(18);
    const params = { actor: null, admits: () => true, recipients: [row], resourceDataKey: dataKey, randomBytes: deterministicRandomBytes, purpose: 'saved-secret' as const };
    const [prepared] = await sealSavedSecretResourceRecipientEnvelopesV1({ ...params, homeId });
    const kem = await loadXWingDraft11();
    const [current, old] = await Promise.all([
      createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))),
      createXWingDraft11Recipient(new Uint8Array(32).fill(19)),
    ]);
    await expect(sealSavedSecretResourceRecipientEnvelopesV1({
      ...params, homeId, actor: { accountId, readXWingPublicKey: async () => old.publicKey },
    })).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
    await expect(sealSavedSecretResourceRecipientEnvelopesV1({
      ...params, homeId, actor: { accountId, readXWingPublicKey: async () => null },
    })).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
    const [ownEnvelope] = await sealSavedSecretResourceRecipientEnvelopesV1({
      ...params, homeId, actor: { accountId, readXWingPublicKey: async () => current.publicKey },
    });
    expect(openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(ownEnvelope!.encryptedDataKey), purpose: 'saved-secret', recipient: current, kem,
    })).toEqual(dataKey);
    const envelope = decodeBase64(prepared!.encryptedDataKey);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'saved-secret', recipient: current, kem })).toEqual(dataKey);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'saved-secret', recipient: old, kem })).toBeNull();
    await expect(sealSavedSecretResourceRecipientEnvelopesV1({ ...params, homeId: 'srv_00000000000000000000000000000000' }))
      .rejects.toMatchObject({ code: 'recipient_key_unavailable' });
    await expect(sealSavedSecretResourceRecipientEnvelopesV1({
      ...params, homeId, recipients: [{ ...row, envelopeStatus: 'prepared' }],
    })).resolves.toEqual([]);
    // Another person the owner didn't choose stays owed; the owner's own copy never asks.
    const admits = () => false;
    await expect(sealSavedSecretResourceRecipientEnvelopesV1({ ...params, homeId, admits,
      actor: { accountId: 'somebody-else' } })).resolves.toEqual([]);
    await expect(sealSavedSecretResourceRecipientEnvelopesV1({ ...params, homeId, admits,
      actor: { accountId, readXWingPublicKey: async () => current.publicKey } })).resolves.toHaveLength(1);
  });

  it.each([false, true])('withdraws Cloud consent in place with another purpose present %s', anotherPurpose => {
    const resourceId = 'owned-connected-account';
    const cloud = { service: 'always_on', purpose: 'cloud_session' } as const;
    const social = { service: 'always_on', purpose: 'growth_x_publish' } as const;
    const remaining = anotherPurpose ? [social] : [];
    const resource = {
      v: 3 as const, name: 'Owner connection', kind: 'token' as const,
      source: { kind: 'qualified-connected-account' as const,
        ref: { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'connection' } },
    };
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { ...resource, hostedWorkerConsents: [cloud, ...remaining] } });
    const request = { resourceId, resourceMode: 'plain' as const, accountMode: 'plain' as const,
      storedContent, withdrawHostedWorkerConsent: cloud };
    expect(prepareSavedSecretResourceUpdateContentV1(request)).toEqual({
      mode: 'plain', content: { ...resource, hostedWorkerConsents: remaining },
    });
  });

  it('stores a consented Connected Account reference without a rotating token copy', () => {
    const referenced = {
      v: 3 as const, name: 'Cloud Social', kind: 'token' as const,
      source: { kind: 'qualified-connected-account' as const,
        ref: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'profile-1' } },
      hostedWorkerConsents: [{ service: 'always_on' as const, purpose: 'growth_x_publish' as const }],
    };
    const parsed = SavedSecretResourceContentV1Schema.parse(referenced);
    expect(sealSavedSecretResourceStoredContentV1({ resourceId: 'cloud-social', mode: 'plain', content: parsed }))
      .toMatchObject({ t: 'plain', v: referenced });
    expect(prepareSavedSecretResourceUpdateContentV1({ resourceId: 'cloud-social', resourceMode: 'plain',
      accountMode: 'e2ee', storedContent: { t: 'plain', v: referenced, storage: { kind: 'connectedAccount' } },
      nextName: 'Renamed' })).toMatchObject({ mode: 'plain', toMode: 'plain', content: { ...referenced, name: 'Renamed' } });
    expect(JSON.stringify(parsed)).not.toContain('refreshToken');
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...referenced, value: 'token-copy' }).success).toBe(false);
  });

  it('keeps a revisioned Cloud Session key only with its exact consent and deletes it on withdrawal', () => {
    const resourceId = 'cloud-key';
    const cloud = { service: 'always_on', purpose: 'cloud_session' } as const;
    const other = { service: 'always_on', purpose: 'growth_x_publish' } as const;
    const cloudSessionCredential = { credentialRevision: 'csr_test_cloud_key_revision', values: { apiKey: 'fixture-key' } };
    const content = {
      v: 3 as const, kind: 'token' as const, name: 'Cloud Account',
      source: { kind: 'qualified-connected-account' as const,
        ref: { service: { pluginId: 'happier.agent.cursor', localId: 'cursor-account' }, accountId: 'connection' } },
      hostedWorkerConsents: [cloud, other],
    };
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { ...content, cloudSessionCredential } });
    expect(storedContent).toMatchObject({ t: 'plain', v: { cloudSessionCredential } });
    expect(SavedSecretResourceContentV1Schema.safeParse({
      ...content, hostedWorkerConsents: [other], cloudSessionCredential,
    }).success).toBe(false);
    expect(prepareSavedSecretResourceUpdateContentV1({ resourceId, resourceMode: 'plain', accountMode: 'e2ee',
      storedContent, withdrawHostedWorkerConsent: cloud })).toEqual({
      mode: 'plain', toMode: 'plain', content: { ...content, hostedWorkerConsents: [other] },
    });
  });
  it('retains the two Email endpoints of one Allow and removes both on withdrawal', () => {
    const resourceId = 'cloud-email';
    const cloud = { service: 'always_on', purpose: 'cloud_session' } as const;
    const other = { service: 'always_on', purpose: 'growth_x_publish' } as const;
    const first = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';
    const second = 'wh_ep_BAAAAAAAAAAAAAAAAAAAAA';
    const endpoints = {
      [first]: { mailbox: 'first@example.test', receivingAddress: 'first@resend.example.test' },
      [second]: { mailbox: 'second@example.test', receivingAddress: 'second@resend.example.test' },
    };
    const content = {
      v: 3 as const, name: 'Email', kind: 'token' as const,
      source: { kind: 'qualified-connected-account' as const,
        ref: { service: { pluginId: 'happier.channel.email', localId: 'email-imap-smtp' }, accountId: 'mailbox' } },
      hostedWorkerConsents: [cloud, other],
    };
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { ...content, cloudSessionEmailEndpoints: endpoints } });
    expect(storedContent).toMatchObject({ t: 'plain', v: { cloudSessionEmailEndpoints: endpoints } });
    expect(SavedSecretResourceContentV1Schema.safeParse({
      ...content, hostedWorkerConsents: [other], cloudSessionEmailEndpoints: endpoints,
    }).success).toBe(false);
    const before = { resourceId, resourceMode: 'plain' as const, accountMode: 'e2ee' as const, storedContent };
    const renewed = { ...endpoints[first], receivingAddress: 'new@resend.example.test' };
    expect(prepareSavedSecretResourceUpdateContentV1({ ...before,
      cloudSessionEmailEndpoint: { endpointId: first, ...renewed },
    })).toEqual({ mode: 'plain', toMode: 'plain', content: {
      ...content, cloudSessionEmailEndpoints: { ...endpoints, [first]: renewed },
    } });
    expect(prepareSavedSecretResourceUpdateContentV1({ ...before, withdrawHostedWorkerConsent: cloud })).toEqual({
      mode: 'plain', toMode: 'plain', content: { ...content, hostedWorkerConsents: [other] },
    });
  });

  it('admits one passkey source at the incumbent create Action without a scalar value', () => {
    const source = { kind: 'passkey' as const, rpId: 'example.com', credentialId: 'AQID', userHandle: 'BAUG',
      privateKey: 'BwgJ', algorithm: -7 as const, signCount: 0, backupEligibility: true, backupState: true };
    const schema = PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.create'];
    expect(schema.parse({ name: 'Passkey', kind: 'other', source })).toEqual({ name: 'Passkey', kind: 'other', source });
    expect(schema.safeParse({ name: 'Passkey', kind: 'other', source, value: 'flattened' }).success).toBe(false);
    expect(schema.safeParse({ name: 'Passkey', kind: 'token', source }).success).toBe(false);
  });
  it('keeps imported RP and credential identity immutable on edit while a rename keeps retained Plain custody', () => {
    const source = { kind: 'passkey' as const, rpId: 'example.com', credentialId: 'AQID', userHandle: 'BAUG',
      privateKey: 'BwgJ', algorithm: -7 as const, signCount: 0, backupEligibility: true, backupState: true };
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'key', mode: 'plain',
      content: { v: 2, name: 'Passkey', kind: 'other', source } });
    const base = { resourceId: 'key', resourceMode: 'plain' as const, accountMode: 'e2ee' as const, storedContent };
    expect(prepareSavedSecretResourceUpdateContentV1({ ...base, nextName: 'Renamed' })).toEqual({
      content: { v: 2, name: 'Renamed', kind: 'other', source }, mode: 'plain', toMode: 'plain' });
    expect(prepareSavedSecretResourceUpdateContentV1({ ...base, nextValue: 'scalar replacement' })).toBeNull();
    expect(prepareSavedSecretResourceUpdateContentV1({ ...base, nextSource: {
      kind: 'external', contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'account', reference: 'locator',
    } })).toBeNull();
    expect(PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.update'].safeParse({ secretId: 'key', expectedUpdatedAt: 1,
      source: { ...source, rpId: 'attacker.example' } }).success).toBe(false);
  });
  it('keeps imported passkey material inside the resource envelope in both Account modes', () => {
    const passkey = { v: 2 as const, name: 'Example passkey', kind: 'other' as const,
      source: { kind: 'passkey' as const, rpId: 'example.com', credentialId: 'AQID', userHandle: 'BAUG',
        privateKey: 'cHJpdmF0ZS1wYXNza2V5LWtleS1tYXRlcmlhbA==', algorithm: -7 as const, signCount: 12, backupEligibility: true, backupState: true } };
    const parsed = SavedSecretResourceContentV1Schema.parse(passkey);
    const resourceDataKey = new Uint8Array(32).fill(7);
    const plain = sealSavedSecretResourceStoredContentV1({ resourceId: 'passkey-1', mode: 'plain', content: parsed });
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'passkey-1', mode: 'plain', storedContent: plain })).toEqual(passkey);
    const encrypted = sealSavedSecretResourceStoredContentV1({ resourceId: 'passkey-1', mode: 'e2ee', content: parsed,
      resourceDataKey, randomBytes: deterministicRandomBytes });
    expect(encrypted.t).toBe('encrypted');
    expect(JSON.stringify(encrypted)).not.toContain(passkey.source.privateKey);
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'passkey-1', mode: 'e2ee', storedContent: encrypted,
      resourceDataKey })).toEqual(passkey);
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'passkey-2', mode: 'e2ee', storedContent: encrypted,
      resourceDataKey })).toBeNull();
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'passkey-1', mode: 'plain', storedContent: encrypted })).toBeNull();
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...passkey, value: 'must-not-flatten' }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...passkey, source: { ...passkey.source, algorithm: -257 } }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...passkey, source: { ...passkey.source, backupEligibility: false } }).success).toBe(false);
  });
  it('round trips an external descriptor without a copied value in both Account modes', () => {
    const external = { v: 2 as const, name: 'Vault token', kind: 'token' as const,
      source: { kind: 'external' as const, contribution: { pluginId: 'acme.vault', localId: 'vault' },
        account: 'my-account', reference: 'op://vault/item/token', metadata: {
          vault: { id: 'vault', name: 'Work' }, item: { id: 'item', title: 'Cloud' },
          field: { id: 'token', title: 'Token', kind: 'CONCEALED' },
        } } };
    const parsed = SavedSecretResourceContentV1Schema.parse(external);
    for (const mode of ['plain', 'e2ee'] as const) {
      const resourceDataKey = new Uint8Array(32).fill(9);
      const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'external', mode, content: parsed,
        resourceDataKey, randomBytes: deterministicRandomBytes });
      expect(openSavedSecretResourceStoredContentV1({ resourceId: 'external', mode, storedContent, resourceDataKey })).toEqual(external);
      expect(prepareSavedSecretResourceUpdateContentV1({ resourceId: 'external', resourceMode: mode, accountMode: mode,
        storedContent, resourceDataKey, nextName: 'Renamed' })?.content).toEqual({ ...external, name: 'Renamed' });
    }
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...external, value: 'copied' }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...external, source: { ...external.source, machineId: 'pinned' } }).success).toBe(false);
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'external', mode: 'plain',
      storedContent: { t: 'plain', v: { ...external, v: 3 } } })).toBeNull();
  });
  it('opens a retained resource by its own mode and owns the update mode and explicit Home directive', () => {
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'retained-key', mode: 'plain', content });
    const input = { resourceId: 'retained-key', resourceMode: 'plain' as const, accountMode: 'e2ee' as const,
      storedContent, nextValue: 'rotated-key' };
    expect(prepareSavedSecretResourceUpdateContentV1(input)).toEqual({
      content: { ...content, value: 'rotated-key' }, mode: 'e2ee', toMode: 'e2ee',
    });
    expect(prepareSavedSecretResourceUpdateContentV1({ ...input, toMode: 'plain' })).toEqual({
      content: { ...content, value: 'rotated-key' }, mode: 'plain', toMode: 'plain',
    });
    expect(prepareSavedSecretResourceUpdateContentV1({ ...input, nextValue: undefined, nextName: 'Renamed' })).toEqual({
      content: { ...content, name: 'Renamed' }, mode: 'plain', toMode: 'plain',
    });
    expect(prepareSavedSecretResourceUpdateContentV1({ ...input, resourceMode: 'e2ee' })).toBeNull();
  });
  it('retains the same hosted delegation when rotating a Home-managed token', () => {
    const original = SavedSecretResourceContentV1Schema.parse({
      ...content,
      hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }],
    });
    const resourceId = 'delegated-token';
    const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: original });

    expect(prepareSavedSecretResourceUpdateContentV1({
      resourceId, resourceMode: 'plain', accountMode: 'e2ee', storedContent,
      nextValue: 'rotated-token', toMode: 'plain',
    })).toEqual({
      content: { ...original, value: 'rotated-token' }, mode: 'plain', toMode: 'plain',
    });
  });
  it('persists plugin creation provenance through plain and E2EE content updates', () => {
    const createdByPlugin = { pluginId: 'acme.database', secretId: 'connection' };
    const original = SavedSecretResourceContentV1Schema.parse({ ...content, createdByPlugin });
    for (const mode of ['plain', 'e2ee'] as const) {
      const resourceDataKey = new Uint8Array(32).fill(9);
      const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId: 'plugin-created', mode,
        content: { ...original, name: 'Renamed connection', value: 'rotated-value' }, resourceDataKey,
        randomBytes: deterministicRandomBytes });
      expect(openSavedSecretResourceStoredContentV1({ resourceId: 'plugin-created', mode, storedContent, resourceDataKey }))
        .toMatchObject({ createdByPlugin, name: 'Renamed connection', value: 'rotated-value' });
    }
  });
  it('opens retained plain and encrypted Secret content while keeping declared bindings and writes strict', () => {
    const resourceDataKey = new Uint8Array(32).fill(7);
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'resource-1', mode: 'plain',
      storedContent: { t: 'plain', v: { ...content, retired: true }, retired: true } })).toEqual(content);
    const payload = { v: 1, resourceId: 'resource-1', mode: 'e2ee', content: { ...content, retired: true }, retired: true };
    const storedContent = { t: 'encrypted', c: sealRawPayload(payload, resourceDataKey), retired: true };
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'resource-1', mode: 'e2ee', storedContent, resourceDataKey }))
      .toEqual(content);
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'resource-2', mode: 'e2ee', storedContent, resourceDataKey }))
      .toBeNull();
    expect(openSavedSecretResourceStoredContentV1({ resourceId: 'resource-1', mode: 'plain',
      storedContent: { t: 'plain', v: { ...content, value: '' }, retired: true } })).toBeNull();
    expect(SavedSecretResourceContentV1Schema.safeParse(payload.content).success).toBe(false);
  });
  it('keeps the action-admitted content schemas browser-neutral while crypto retains the compatibility export', () => {
    expect(SavedSecretResourceContentV1Schema).toBe(BrowserSafeSavedSecretResourceContentV1Schema);
    expect(SavedSecretResourceStoredContentV1Schema).toBe(BrowserSafeSavedSecretResourceStoredContentV1Schema);
  });

  it('keeps content and both stored envelope arms closed while reusing Saved Secret field bounds', () => {
    expect(SavedSecretResourceContentV1Schema.parse(content)).toEqual(content);
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...content, extra: true }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...content, name: 'n'.repeat(101) }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...content, kind: 'certificate' }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.safeParse({ ...content, value: '' }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.parse({ ...content, value: ' \t ' }).value).toBe(' \t ');
    expect(SavedSecretResourceContentV1Schema.safeParse({
      ...content,
      value: 'x'.repeat(ACCOUNT_SETTING_MAX_STRING_BYTES + 1),
    }).success).toBe(false);
    expect(SavedSecretResourceContentV1Schema.safeParse({
      ...content,
      value: '\u0000'.repeat(ACCOUNT_SETTING_MAX_STRING_BYTES),
    }).success).toBe(false);

    expect(SavedSecretResourceStoredContentV1Schema.safeParse({ t: 'plain', v: content, extra: true }).success).toBe(false);
    expect(SavedSecretResourceStoredContentV1Schema.safeParse({ t: 'encrypted', c: 'AA==', extra: true }).success).toBe(false);
    expect(SavedSecretResourceStoredContentV1Schema.safeParse({ t: 'encrypted', c: 'AA==' }).success).toBe(false);
    expect(SavedSecretResourceStoredContentV1Schema.safeParse({ t: 'encrypted', c: 'not canonical base64' }).success).toBe(false);
    expect(SavedSecretResourceStoredContentV1Schema.safeParse({
      t: 'encrypted',
      c: encodeBase64(new Uint8Array(SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1), 'base64'),
    }).success).toBe(true);
    expect(SavedSecretResourceStoredContentV1Schema.safeParse({
      t: 'encrypted',
      c: encodeBase64(new Uint8Array(SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1 + 1), 'base64'),
    }).success).toBe(false);
  });

  it('round-trips E2EE content and binds ciphertext to its resource id and mode', () => {
    const resourceDataKey = new Uint8Array(32).fill(7);
    const stored = sealSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'e2ee',
      content,
      resourceDataKey,
      randomBytes: deterministicRandomBytes,
    });

    expect(stored.t).toBe('encrypted');
    expect(SavedSecretResourceStoredContentV1Schema.parse(stored)).toEqual(stored);
    expect(openSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'e2ee',
      storedContent: stored,
      resourceDataKey,
    })).toEqual(content);
    expect(openSavedSecretResourceStoredContentV1({
      resourceId: 'resource-2',
      mode: 'e2ee',
      storedContent: stored,
      resourceDataKey,
    })).toBeNull();
    expect(openSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'plain',
      storedContent: stored,
    })).toBeNull();

    const corrupted = decodeBase64(stored.t === 'encrypted' ? stored.c : '', 'base64');
    corrupted[corrupted.length - 1] ^= 0xff;
    expect(openSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'e2ee',
      storedContent: { t: 'encrypted', c: encodeBase64(corrupted, 'base64') },
      resourceDataKey,
    })).toBeNull();
  });

  it('gives the Home its own copy of an allowed key, which no device reads, and drops it with every save that does not ask again', () => {
    const resourceDataKey = new Uint8Array(32).fill(7);
    const seal = (allowHomeUse?: boolean) => sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-1', mode: 'e2ee', content, resourceDataKey,
      randomBytes: deterministicRandomBytes, ...(allowHomeUse ? { allowHomeUse } : {}) });
    const open = (storedContent: ReturnType<typeof seal>) => openSavedSecretResourceStoredContentV1({ resourceId: 'resource-1', mode: 'e2ee', storedContent, resourceDataKey });
    const allowed = seal(true);
    if (allowed.t !== 'encrypted') throw new Error('Expected encrypted content');
    expect(SavedSecretResourceStoredContentV1Schema.parse(allowed)).toMatchObject({ homeCopy: { value: content.value, consent: { service: 'always_on', purpose: 'cloud_session' } } });
    expect(seal()).not.toHaveProperty('homeCopy');
    // A Home that adds or changes the copy changes nothing the person's devices use, and it can't stand in for a value they can't open.
    const homeCopy = { consent: { service: 'always_on' as const, purpose: 'cloud_session' as const }, value: 'key-of-the-home' };
    expect(open({ ...allowed, homeCopy })).toEqual(content);
    expect(open({ ...allowed, c: encodeBase64(new Uint8Array(64), 'base64'), homeCopy })).toBeNull();

    const update = { resourceId: 'resource-1', resourceMode: 'e2ee' as const, accountMode: 'e2ee' as const, storedContent: allowed, resourceDataKey };
    const next = (change: Partial<Parameters<typeof prepareSavedSecretResourceUpdateContentV1>[0]>) => prepareSavedSecretResourceUpdateContentV1({ ...update, ...change });
    for (const change of [{ nextValue: 'replaced-key' }, { nextName: 'New name' }, { withdrawHostedWorkerConsent: homeCopy.consent }]) {
      const saved = next(change);
      expect(saved).toMatchObject({ mode: 'e2ee' });
      expect(saved).not.toHaveProperty('allowHomeUse');
    }
    expect(next({ nextValue: 'replaced-key', allowHomeUse: true })).toMatchObject({ content: { value: 'replaced-key' }, mode: 'e2ee', allowHomeUse: true });
    expect(prepareSavedSecretResourceUpdateContentV1({ ...update, resourceMode: 'plain', storedContent: { t: 'plain', v: content }, accountMode: 'plain', allowHomeUse: true })).toBeNull();
  });

  it.each([
    ['wrong codec version', { v: 2, resourceId: 'resource-1', mode: 'e2ee', content }],
    ['wrong bound mode', { v: 1, resourceId: 'resource-1', mode: 'plain', content }],
  ])('rejects decrypted payloads with %s', (_label, payload) => {
    const resourceDataKey = new Uint8Array(32).fill(7);
    expect(openSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'e2ee',
      storedContent: { t: 'encrypted', c: sealRawPayload(payload, resourceDataKey) },
      resourceDataKey,
    })).toBeNull();
  });

  it('seals and opens a plain resource without key material or randomness', () => {
    const stored = sealSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'plain',
      content,
    });

    expect(stored).toEqual({ t: 'plain', v: content, storage: { kind: 'value' } });
    expect(SavedSecretResourceStoredContentV1Schema.parse(stored)).toEqual(stored);
    expect(openSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'plain',
      storedContent: stored,
    })).toEqual(content);
    expect(openSavedSecretResourceStoredContentV1({
      resourceId: 'resource-1',
      mode: 'e2ee',
      storedContent: stored,
      resourceDataKey: new Uint8Array(32).fill(7),
    })).toBeNull();
  });
});

describe('isHostedWorkerConsentAllowedOnE2eeAccount', () => {
  it('admits the deploy, data view, Telegram result and growth consents and refuses the webhook status notice', () => {
    expect(isHostedWorkerConsentAllowedOnE2eeAccount({ service: 'always_on', purpose: 'api_deploy' })).toBe(true);
    expect(isHostedWorkerConsentAllowedOnE2eeAccount({ service: 'always_on', purpose: 'telegram_automation_result' })).toBe(true);
    expect(isHostedWorkerConsentAllowedOnE2eeAccount({ service: 'always_on', purpose: 'growth_x_publish' })).toBe(true);
    expect(isHostedWorkerConsentAllowedOnE2eeAccount({ service: 'always_on', purpose: 'channel_status_notice' })).toBe(false);
    expect(isHostedWorkerConsentAllowedOnE2eeAccount({ service: 'voice', purpose: 'api_deploy' })).toBe(false);
    // A key stored readable by the Home may not carry the wake consent; a link to the connected account may.
    const wake = { service: 'always_on', purpose: 'cloud_machine_wake' } as const;
    expect(isHostedWorkerConsentAllowedOnE2eeAccount(wake)).toBe(false);
    expect(isHostedWorkerConsentAllowedOnE2eeAccount(wake, true)).toBe(true);
    expect(isHostedWorkerConsentAllowedOnE2eeAccount({ service: 'always_on', purpose: 'channel_status_notice' }, true)).toBe(false);
  });
});
