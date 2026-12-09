import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { sha512 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

import {
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  XWING_DRAFT11_CIPHERTEXT_BYTES,
  XWING_DRAFT11_PUBLIC_KEY_BYTES,
  XWING_DRAFT11_SEED_BYTES,
  XWING_DRAFT11_SHARED_SECRET_BYTES,
} from './encryptedDataKeyEnvelopeFormatV1.js';
import type { EncryptedDataKeyPurpose } from './keyDerivation.js';

export type XWingBoxPurpose = EncryptedDataKeyPurpose
  | 'daemon-root' | 'requester-bootstrap' | 'machine-secret-grant' | 'workspace-sync'
  | 'runner-launch' | 'runner-reply' | 'runner-endpoint-facts' | 'team-credential' | 'quota-broker-material'
  | 'webhook-delivery' | 'connected-service-oauth' | 'connected-service-device-auth'
  | 'home-directory-approval' | 'embed-options' | 'qr-token';

export type XWingDraft11Recipient = Readonly<{ publicKey: Uint8Array; secretKey: Uint8Array }>;

export type XWingDraft11Kem = Readonly<{
  encapsulate(publicKey: Uint8Array, random: Uint8Array): { cipherText: Uint8Array; sharedSecret: Uint8Array };
  decapsulate(ciphertext: Uint8Array, secretKey: Uint8Array): Uint8Array;
}>;

export type XWingBoxDigest = Readonly<{
  sha256(message: Uint8Array): Uint8Array;
  hmacSha512(key: Uint8Array, message: Uint8Array): Uint8Array;
}>;

const portableDigest: XWingBoxDigest = {
  sha256,
  hmacSha512: (key, message) => hmac(sha512, key, message),
};

const XWING_DRAFT11_ENCAPSULATION_RANDOM_BYTES = 64;
const KEM_CIPHERTEXT_OFFSET = 1;
const BOX_OFFSET = KEM_CIPHERTEXT_OFFSET + XWING_DRAFT11_CIPHERTEXT_BYTES;
const textEncoder = new TextEncoder();
const domain = 'happier:box-other:xwing-draft11:v1';

function deriveBoxMaterial(params: Readonly<{
  sharedSecret: Uint8Array;
  purpose: XWingBoxPurpose;
  ciphertext: Uint8Array;
  recipientPublicKey: Uint8Array;
  context: Uint8Array;
  digest?: XWingBoxDigest;
}>): Uint8Array {
  const { sharedSecret, ciphertext, recipientPublicKey, context, purpose, digest = portableDigest } = params;
  const label = textEncoder.encode(`${domain}\0${purpose}\0`);
  const contextHash = digest.sha256(context);
  const input = new Uint8Array(label.length + ciphertext.length + recipientPublicKey.length + contextHash.length);
  input.set(label);
  input.set(ciphertext, label.length);
  input.set(recipientPublicKey, label.length + ciphertext.length);
  input.set(contextHash, label.length + ciphertext.length + recipientPublicKey.length);
  return digest.hmacSha512(sharedSecret, input);
}

export function sealXWingBoxV1(params: Readonly<{
  plaintext: Uint8Array;
  recipientPublicKey: Uint8Array;
  purpose: XWingBoxPurpose;
  context: Uint8Array;
  kem: XWingDraft11Kem;
  randomBytes: (length: number) => Uint8Array;
  digest?: XWingBoxDigest;
}>): Uint8Array<ArrayBuffer> {
  const { plaintext, recipientPublicKey, kem, randomBytes } = params;
  if (recipientPublicKey.length !== XWING_DRAFT11_PUBLIC_KEY_BYTES) throw new Error('Invalid X-Wing recipient public key length');
  const { cipherText: ciphertext, sharedSecret } = kem.encapsulate(recipientPublicKey,
    randomBytes(XWING_DRAFT11_ENCAPSULATION_RANDOM_BYTES));
  try {
    if (ciphertext.length !== XWING_DRAFT11_CIPHERTEXT_BYTES || sharedSecret.length !== XWING_DRAFT11_SHARED_SECRET_BYTES) {
      throw new Error('Invalid X-Wing encapsulation output');
    }
    const material = deriveBoxMaterial({ ...params, ciphertext, sharedSecret });
    try {
      const boxed = tweetnacl.secretbox(plaintext, material.subarray(32, 56), material.subarray(0, 32));
      const result = new Uint8Array(BOX_OFFSET + boxed.length);
      result[0] = ENCRYPTED_DATA_KEY_OTHER_TAG;
      result.set(ciphertext, KEM_CIPHERTEXT_OFFSET);
      result.set(boxed, BOX_OFFSET);
      return result;
    } finally {
      material.fill(0);
    }
  } finally {
    sharedSecret.fill(0);
  }
}

export type XWingBoxOpenInput = Readonly<{
  envelope: Uint8Array;
  recipient: XWingDraft11Recipient;
  purpose: XWingBoxPurpose;
  context: Uint8Array;
}>;

export type XWingBoxOpener = (input: XWingBoxOpenInput) => Promise<Uint8Array | null>;

export async function openXWingBoxV1WithPortableKem(input: XWingBoxOpenInput): Promise<Uint8Array | null> {
  const { loadXWingDraft11 } = await import('./xWingDraft11.js');
  return openXWingBoxV1({ ...input, kem: await loadXWingDraft11() });
}

export function openXWingBoxV1(params: XWingBoxOpenInput & Readonly<{
  kem: XWingDraft11Kem;
  digest?: XWingBoxDigest;
}>): Uint8Array | null {
  const { envelope, recipient, kem } = params;
  if (envelope[0] !== ENCRYPTED_DATA_KEY_OTHER_TAG || envelope.length < BOX_OFFSET + tweetnacl.secretbox.overheadLength
    || recipient.publicKey.length !== XWING_DRAFT11_PUBLIC_KEY_BYTES || recipient.secretKey.length !== XWING_DRAFT11_SEED_BYTES) return null;
  const ciphertext = envelope.subarray(KEM_CIPHERTEXT_OFFSET, BOX_OFFSET);
  try {
    const sharedSecret = kem.decapsulate(ciphertext, recipient.secretKey);
    try {
      if (sharedSecret.length !== XWING_DRAFT11_SHARED_SECRET_BYTES) return null;
      const material = deriveBoxMaterial({ ...params, ciphertext, sharedSecret, recipientPublicKey: recipient.publicKey });
      try {
        return tweetnacl.secretbox.open(envelope.subarray(BOX_OFFSET), material.subarray(32, 56), material.subarray(0, 32));
      } finally {
        material.fill(0);
      }
    } finally {
      sharedSecret.fill(0);
    }
  } catch {
    return null;
  }
}
