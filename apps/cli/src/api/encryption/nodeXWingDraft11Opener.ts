import * as crypto from 'node:crypto';

import { XWING_DRAFT11_CIPHERTEXT_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { XWingDraft11KeygenKem } from '@happier-dev/protocol/crypto/xWingDraft11';

const mlKemSeedBytes = 64;
const x25519KeyBytes = 32;
const mlKemCiphertextBytes = XWING_DRAFT11_CIPHERTEXT_BYTES - x25519KeyBytes;
const label = '\\.//^\\';

type RawKeyObject = crypto.KeyObject & { export(options: { format: 'raw-public' }): Buffer };

// The npm entry point still supports the older Node types. The runtime probe below admits these newer APIs.
const nativeCrypto = crypto as unknown as Omit<typeof crypto, 'createPrivateKey' | 'createPublicKey' | 'decapsulate'> & {
  createPrivateKey(input: { key: Uint8Array; format: 'raw-seed' | 'raw-private'; asymmetricKeyType: 'ml-kem-768' | 'x25519' }): crypto.KeyObject;
  createPublicKey(input: crypto.KeyObject | { key: Uint8Array; format: 'raw-public'; asymmetricKeyType: 'x25519' }): RawKeyObject;
  decapsulate(key: crypto.KeyObject, ciphertext: Uint8Array): Buffer;
};

export function deriveNodeX25519SharedSecret(ephemeral: Uint8Array, recipient: Uint8Array): Uint8Array {
  const privateKey = nativeCrypto.createPrivateKey({ key: recipient, format: 'raw-private', asymmetricKeyType: 'x25519' });
  return agreeX25519(privateKey, ephemeral);
}

function agreeX25519(privateKey: crypto.KeyObject, ephemeral: Uint8Array): Buffer {
  const publicKey = nativeCrypto.createPublicKey({ key: ephemeral, format: 'raw-public', asymmetricKeyType: 'x25519' });
  return crypto.diffieHellman({ privateKey, publicKey });
}

export function createNodeXWingDraft11Opener(): Pick<XWingDraft11KeygenKem, 'keygen' | 'decapsulate'> {
  const keys = new WeakMap<Uint8Array, { mlKem: crypto.KeyObject; x25519: crypto.KeyObject; x25519Public: Buffer }>();

  return {
    keygen(seed) {
      // X-Wing draft 11 expands its seed into the ML-KEM seed followed by the X25519 scalar.
      const expanded = crypto.createHash('shake256', { outputLength: mlKemSeedBytes + x25519KeyBytes }).update(seed).digest();
      try {
        const mlKem = nativeCrypto.createPrivateKey({ key: expanded.subarray(0, mlKemSeedBytes),
          format: 'raw-seed', asymmetricKeyType: 'ml-kem-768' });
        const x25519 = nativeCrypto.createPrivateKey({ key: expanded.subarray(mlKemSeedBytes),
          format: 'raw-private', asymmetricKeyType: 'x25519' });
        const x25519Public = nativeCrypto.createPublicKey(x25519).export({ format: 'raw-public' });
        const publicKey = Buffer.concat([nativeCrypto.createPublicKey(mlKem).export({ format: 'raw-public' }), x25519Public]);
        const secretKey = new Uint8Array(seed);
        keys.set(secretKey, { mlKem, x25519, x25519Public });
        return { publicKey, secretKey };
      } finally { expanded.fill(0); }
    },
    decapsulate(ciphertext, secretKey) {
      const recipient = keys.get(secretKey);
      if (!recipient) throw new Error('X-Wing recipient is outside this read');
      const ephemeral = ciphertext.subarray(mlKemCiphertextBytes);
      const mlKemSecret = nativeCrypto.decapsulate(recipient.mlKem, ciphertext.subarray(0, mlKemCiphertextBytes));
      try {
        const x25519Secret = agreeX25519(recipient.x25519, ephemeral);
        try {
          return crypto.createHash('sha3-256').update(mlKemSecret).update(x25519Secret)
            .update(ephemeral).update(recipient.x25519Public).update(label).digest();
        } finally { x25519Secret.fill(0); }
      } finally { mlKemSecret.fill(0); }
    },
  };
}

let nativeAvailable: boolean | undefined;

/** The SEA targets ship Node 26. The npm entry point can run on a host without these key imports. */
export function hasNodeXWingDraft11(): boolean {
  if (nativeAvailable !== undefined) return nativeAvailable;
  if (typeof nativeCrypto.decapsulate !== 'function') return (nativeAvailable = false);
  try {
    const recipient = createNodeXWingDraft11Opener().keygen(new Uint8Array(32));
    recipient.secretKey.fill(0);
    return (nativeAvailable = true);
  } catch {
    return (nativeAvailable = false);
  }
}
