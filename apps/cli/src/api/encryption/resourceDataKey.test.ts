import { describe, expect, expectTypeOf, it } from 'vitest';

import { createResourceDataKey, openResourceDataKey } from './resourceDataKey';
import type { AdmittedAccountSealRecipient } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { libsodiumPublicKeyFromSecretKey } from '@/api/encryption';
import { deriveKey } from '@/utils/deriveKey';
import { openSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import { decodeEncryptedDataKeyEnvelopeV1Base64, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

describe('resource data key envelopes', () => {
  const credentials = {
    token: 'owner', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
  };

  it('requires exactly one source of recipient custody at compilation', () => {
    type BirthInput = Parameters<typeof createResourceDataKey>[0];
    type BirthBase = Pick<BirthInput, 'credentials' | 'mode' | 'purpose'>;
    expectTypeOf<BirthBase>().not.toMatchTypeOf<BirthInput>();
    expectTypeOf<BirthBase & { suite: 'self'; accountRecipient: AdmittedAccountSealRecipient }>()
      .not.toMatchTypeOf<BirthInput>();
  });

  it('creates a pre-ID SELF Session key and opens it through the ordinary Session reader', async () => {
    const born = await createResourceDataKey({ suite: 'self', purpose: 'session', credentials, mode: 'e2ee' });
    expect(born.mode).toBe('e2ee');
    if (born.mode !== 'e2ee') throw new Error('Expected encrypted Session');
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(born.dataEncryptionKey);
    expect(envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    expect(openSessionDataEncryptionKey({ credential: credentials, encryptedDataEncryptionKeyBase64: born.dataEncryptionKey }))
      .toEqual(born.dataKey);
    await expect(openResourceDataKey({ credentials, mode: 'e2ee', purpose: 'machine', dataEncryptionKey: born.dataEncryptionKey }))
      .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });

  it('requests a relink when predecessor requester credentials need a SELF key', async () => {
    const requester = { encryption: { type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(8),
      machineKey: new Uint8Array(32).fill(7) } };
    const born = await createResourceDataKey({ suite: 'self', purpose: 'session', credentials, mode: 'e2ee' });
    await expect(openResourceDataKey({ credentials: requester, mode: 'e2ee', purpose: 'session',
      dataEncryptionKey: born.dataEncryptionKey })).rejects.toMatchObject({ code: 're_link_required' });
  });

  it('opens each independent resource key only for its actual recipient', async () => {
    const first = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee',
      expectedContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(libsodiumPublicKeyFromSecretKey(
        await deriveKey(credentials.encryption.secret, 'Happy EnCoder', ['content']),
      )),
    });
    const second = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
    expect(first.dataKey).not.toEqual(second.dataKey);
    await expect(openResourceDataKey({ credentials, mode: 'e2ee', purpose: 'session', dataEncryptionKey: first.dataEncryptionKey }))
      .resolves.toEqual(first);
    await expect(openResourceDataKey({
      credentials: { encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } },
      mode: 'e2ee', purpose: 'session', dataEncryptionKey: first.dataEncryptionKey,
    })).rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
    await expect(openResourceDataKey({
      credentials: { encryption: null }, mode: 'e2ee', purpose: 'session', dataEncryptionKey: first.dataEncryptionKey,
    })).rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });

  it('keeps explicit plain resources keyless and rejects mode/envelope disagreement', async () => {
    const keyless = { token: 'plain', encryption: null };
    const plain = { mode: 'plain', dataKey: null, dataEncryptionKey: null };
    await expect(createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials: keyless, mode: 'plain' })).resolves.toEqual(plain);
    await expect(openResourceDataKey({ credentials: keyless, mode: 'plain', purpose: 'session', dataEncryptionKey: null }))
      .resolves.toEqual(plain);
    await expect(openResourceDataKey({ credentials, mode: 'plain', purpose: 'session', dataEncryptionKey: 'not-plain' }))
      .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
    await expect(openResourceDataKey({ credentials, mode: 'e2ee', purpose: 'session', dataEncryptionKey: null }))
      .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });

  it('rejects a stale owner binding before creating a resource envelope', async () => {
    await expect(createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee',
      ...{ expectedContentPublicKeyFingerprint: 'a'.repeat(64) },
    })).rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });
});
