import { createHmac } from 'node:crypto';

import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import {
  admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
} from '../crypto/accountScopedCipher.js';
import {
  ACCOUNT_SCOPED_BLOB_V1_MAGIC, ACCOUNT_SCOPED_BLOB_V2_MAGIC, ACCOUNT_SCOPED_BLOB_V2_PREFIX, ACCOUNT_SCOPED_KIND_BYTE,
} from '../crypto/accountScopedCipherEnvelope.js';
import { encodeBase64 } from '../crypto/base64.js';
import { sealBoxBundle } from '../crypto/boxBundle.js';
import { readAccountEncryptionOffAtMsV1, sealAccountEncryptionOffStatementV1 } from './encryptionOffStatementV1.js';

const randomBytes = (length: number) => tweetnacl.randomBytes(length);
const beforeUpgrade = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
const afterUpgrade = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 });
const named = { accountId: 'account', homeId: 'home' };
const derivedKey = (key: Uint8Array) => new Uint8Array(createHmac('sha512', key)
  .update('happier:account_scoped:account_encryption_off:v1').digest().subarray(0, 32));
const secret = new Uint8Array(32).fill(7);
const contentSecretKey = deriveAccountMachineKeyFromRecoverySecret(secret);
const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(contentSecretKey).publicKey;
const contentRoot = new Uint8Array(32).fill(5);
/** A computer 0.2 paired: it holds the content key, never the Account secret or the newer root. */
const pairedBy02: AccountScopedContentCryptoMaterial = { type: 'dataKey', machineKey: contentSecretKey };
const app: AccountScopedContentCryptoMaterial = { type: 'legacy', secret, contentRoot };

describe('the statement that encryption was turned off', () => {
  it('opens on a computer 0.2 paired while such computers are still served, and needs the newer key after that', () => {
    const older = sealAccountEncryptionOffStatementV1({ ...named, offAtMs: 5, material: app, writePolicy: beforeUpgrade, randomBytes });
    const newer = sealAccountEncryptionOffStatementV1({ ...named, offAtMs: 6, material: app, writePolicy: afterUpgrade, randomBytes });
    expect(readAccountEncryptionOffAtMsV1({ ...named, ciphertext: older, material: pairedBy02 })).toBe(5);
    expect(readAccountEncryptionOffAtMsV1({ ...named, ciphertext: newer, material: pairedBy02 })).toBeNull();
    expect(readAccountEncryptionOffAtMsV1({ ...named, ciphertext: newer, material: { ...pairedBy02, contentRoot } })).toBe(6);
  });

  it('names one Account and one Home, and no other kind of record stands in for it', () => {
    const ciphertext = sealAccountEncryptionOffStatementV1({ ...named, offAtMs: 5, material: app, writePolicy: beforeUpgrade, randomBytes });
    expect(readAccountEncryptionOffAtMsV1({ ...named, accountId: 'other', ciphertext, material: app })).toBeNull();
    expect(readAccountEncryptionOffAtMsV1({ ...named, homeId: 'other', ciphertext, material: app })).toBeNull();
    const otherKind = sealAccountScopedBlobCiphertext({ kind: 'account_settings', material: app, writePolicy: beforeUpgrade, randomBytes,
      payload: { v: 1, ...named, offAtMs: 5 } });
    expect(readAccountEncryptionOffAtMsV1({ ...named, ciphertext: otherKind, material: app })).toBeNull();
  });

  // The Home knows the content public key. Whatever it can make with that must not count.
  it('refuses everything that can be made with only the content public key', () => {
    const payload = new TextEncoder().encode(JSON.stringify({ v: 1, ...named, offAtMs: 5 }));
    const secretbox = (key: Uint8Array) => {
      const nonce = randomBytes(24);
      return Uint8Array.of(...nonce, ...tweetnacl.secretbox(payload, nonce, key));
    };
    const bodies = {
      'box to the public key': sealBoxBundle({ plaintext: payload, recipientPublicKey: contentPublicKey, randomBytes }),
      'public key as the key': secretbox(contentPublicKey),
      'key derived from the public key': secretbox(derivedKey(contentPublicKey)),
    };
    const kindByte = ACCOUNT_SCOPED_KIND_BYTE.account_encryption_off;
    for (const material of [pairedBy02, { ...pairedBy02, contentRoot }, app]) {
      for (const [name, body] of Object.entries(bodies)) {
        const older = encodeBase64(Uint8Array.of(ACCOUNT_SCOPED_BLOB_V1_MAGIC, kindByte, ...body));
        const newer = `${ACCOUNT_SCOPED_BLOB_V2_PREFIX}${encodeBase64(Uint8Array.of(ACCOUNT_SCOPED_BLOB_V2_MAGIC, kindByte, ...body))}`;
        for (const ciphertext of [encodeBase64(body), older, newer]) {
          expect(readAccountEncryptionOffAtMsV1({ ...named, ciphertext, material }), name).toBeNull();
        }
      }
    }
    // The same frame with the key only a holder of the secret content key can derive does open.
    const genuine = encodeBase64(Uint8Array.of(ACCOUNT_SCOPED_BLOB_V1_MAGIC, kindByte, ...secretbox(derivedKey(contentSecretKey))));
    expect(readAccountEncryptionOffAtMsV1({ ...named, ciphertext: genuine, material: pairedBy02 })).toBe(5);
  });
});
