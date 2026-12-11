import { describe, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { createAccountKvCipher, openAccountKvJsonRow } from './accountKvCipher.js';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from './accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from './sessionDataKeyBundleWebCrypto.js';
import { legacyAccountKvVectors } from './fixtures/accountKvLegacyV0.js';

const secret = new Uint8Array(32).fill(7);
const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
const dataKeyCipher = (key: Uint8Array) => ({
  seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
  open: (encoded: string) => openSessionDataKeyBundleV0(decodeBase64(encoded), key),
});
const predecessor = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
const legacy = () => createAccountKvCipher({ mode: 'e2ee', material: { type: 'legacy', secret }, dataKeyCipher, writePolicy: predecessor });
const paired = () => createAccountKvCipher({ mode: 'e2ee', material: { type: 'dataKey', machineKey }, dataKeyCipher, writePolicy: predecessor });
const envelope = (value: unknown) => encodeBase64(new TextEncoder().encode(JSON.stringify(value)));

describe('raw Account-KV canonical cipher', () => {
  it('opens both pinned predecessor shapes and reads explicit writes from paired data-key custody', async () => {
    for (const row of legacyAccountKvVectors) {
      expect(await legacy().open(row.encoded)).toEqual({ value: row.value });
      expect(await paired().open(await legacy().seal(row.value))).toEqual({ value: row.value });
      expect(await legacy().open(envelope({ t: 'encrypted', c: row.encoded }))).toEqual({ value: row.value });
    }
  });

  it('keeps the predecessor key read-only for raw rows and nested Account ciphertext', async () => {
    const value = { current: true };
    const rotated = {
      type: 'legacy' as const,
      secret: new Uint8Array(32).fill(8),
      contentRoot: new Uint8Array(32).fill(9),
      legacyContentKey: machineKey,
    };
    const stale = createAccountKvCipher({ mode: 'e2ee', material: rotated,
      writePolicy: predecessor, dataKeyCipher });
    const current = createAccountKvCipher({ mode: 'e2ee', material: rotated,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), dataKeyCipher });
    expect(await current.open(await legacy().seal(value))).toEqual({ value });
    const ciphertext = await current.sealEncrypted(value);
    expect(await current.open(ciphertext)).toEqual({ value });
    await expect(legacy().open(ciphertext)).rejects.toMatchObject({ code: 're_link_required' });
    await expect(stale.seal(value)).rejects.toMatchObject({ code: 're_link_required' });
    await expect(stale.sealEncrypted(value)).rejects.toMatchObject({ code: 're_link_required' });
  });

  it('preserves complete authenticated JSON before projection and does not confuse falsy values with failure', async () => {
    const value = { unknownFutureField: { nested: [null, false, 0, '', 'é🚀'] }, predecessor: legacyAccountKvVectors[0].value };
    const nonce = new Uint8Array(24).fill(2);
    const body = nacl.secretbox(new TextEncoder().encode(JSON.stringify(value)), nonce, secret);
    const bytes = new Uint8Array(nonce.length + body.length);
    bytes.set(nonce); bytes.set(body, nonce.length);
    const stored = { value: encodeBase64(bytes), version: 4 };
    expect(await openAccountKvJsonRow({ row: stored, cipher: legacy(), requireCurrent: () => {} }))
      .toEqual({ value, version: 4 });
    for (const falsy of [null, false, 0, '']) {
      expect(await legacy().open(await paired().seal(falsy))).toEqual({ value: falsy });
    }
  });

  it('returns an observed tombstone and refuses an open in a retired scope', async () => {
    const cipher = legacy();
    expect(await openAccountKvJsonRow({ row: { value: null, version: 7 }, cipher, requireCurrent: () => {} }))
      .toEqual({ value: null, version: 7, tombstone: true });
    const row = { value: legacyAccountKvVectors[1].encoded, version: 6 };
    await expect(openAccountKvJsonRow({ row, cipher, requireCurrent: () => { throw new Error('retired'); } }))
      .rejects.toThrow('retired');
  });

  it('requires explicit envelope/mode agreement, without constructing material for plain Accounts', async () => {
    const plain = createAccountKvCipher({ mode: 'plain', material: null,
      dataKeyCipher: () => { throw new Error('must not construct a key'); } });
    const value = { nested: ['preserved'] };
    expect(await plain.open(await plain.seal(value))).toEqual({ value });
    await expect(legacy().open(await plain.seal(value))).rejects.toMatchObject({ code: 'account_stored_json_mode_mismatch' });
    await expect(plain.open(legacyAccountKvVectors[0].encoded)).rejects.toMatchObject({ code: 'account_stored_json_mode_mismatch' });
    await expect(legacy().open(envelope({ t: 'encrypted', c: 42 }))).rejects.toMatchObject({ code: 'account_kv_content_unreadable' });
    await expect(paired().open(legacyAccountKvVectors[0].encoded)).rejects.toMatchObject({ code: 'account_kv_content_unreadable' });
  });
});
