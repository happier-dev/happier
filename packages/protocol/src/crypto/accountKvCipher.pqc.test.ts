import { expect, it } from 'vitest';

import { createAccountKvCipher, openAccountKvJsonRow } from './accountKvCipher.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { legacyAccountKvVectors } from './fixtures/accountKvLegacyV0.js';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from './sessionDataKeyBundleWebCrypto.js';

const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7), contentRoot: new Uint8Array(32).fill(0x42) };
const dataKeyCipher = (key: Uint8Array) => ({
  seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
  open: (encoded: string) => openSessionDataKeyBundleV0(decodeBase64(encoded), key),
});
const randomBytes = (length: number) => Uint8Array.from({ length }, (_, index) => index);
// Fixed nonce and root, computed with Python HMAC-SHA-512 and libsodium.
const ciphertext = 'pqc2:ogAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhdAyqU3W6+CUi+EoTdbwDCUCJ+11RoIhPS0c52UxN33VeaRNzZ+3TJvguoPHpmTdeDby+gtqhzrOjv69YhiTuTzRBIbX/6V9ReyWE8DL0HL6D7ZTv9lXvLVf4ZcnVfe';

it('opens released raw KV at its stored revision without a read-triggered write', async () => {
  const cipher = createAccountKvCipher({ mode: 'e2ee', material, dataKeyCipher });
  const row = { value: legacyAccountKvVectors[0].encoded, version: 3 };
  expect(await openAccountKvJsonRow({ row, cipher, requireCurrent: () => {} }))
    .toEqual({ value: legacyAccountKvVectors[0].value, version: 3 });
});

it('dispatches raw KV v2 in unwrapped and explicitly encrypted storage', async () => {
  const input = { mode: 'e2ee' as const, material, dataKeyCipher, randomBytes };
  const predecessor = createAccountKvCipher(input);
  const v2 = createAccountKvCipher({ ...input, accountScopedWriteV2At: 1 });
  const value = { current: true };
  expect(await predecessor.open(ciphertext)).toEqual({ value });
  const wrapped = encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: ciphertext })));
  expect(await predecessor.open(wrapped)).toEqual({ value });
  // UserKVStore persists decoded transport bytes and Base64-encodes them on read.
  const emitted = await v2.seal(value);
  expect(emitted).toBe(wrapped);
  expect(await predecessor.open(encodeBase64(decodeBase64(emitted)))).toEqual({ value });
  const plain = createAccountKvCipher({ mode: 'plain', material: null, dataKeyCipher });
  await expect(plain.open(ciphertext)).rejects.toMatchObject({ code: 'account_stored_json_mode_mismatch' });
  await expect(predecessor.open('pqc2:')).rejects.toMatchObject({ code: 'account_kv_content_unreadable' });
});
