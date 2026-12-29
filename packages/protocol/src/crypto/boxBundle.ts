import tweetnacl from 'tweetnacl';
import { sha512 } from '@noble/hashes/sha2.js';

import {
  BOX_BUNDLE_MIN_BYTES,
  BOX_BUNDLE_NONCE_BYTES,
  BOX_BUNDLE_PUBLIC_KEY_BYTES,
} from './boxBundleFormat.js';
import { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';

export { BOX_BUNDLE_MIN_BYTES, BOX_BUNDLE_NONCE_BYTES, BOX_BUNDLE_PUBLIC_KEY_BYTES };
export { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';

/** A host can supply X25519 while the Box format and authenticated open stay here. */
export type BoxBundleKeyAgreement = (publicKey: Uint8Array, secretKey: Uint8Array) => Uint8Array;

// TweetNaCl exposes its HSalsa20 primitive at runtime but omits lowlevel from its declarations.
const boxHsalsa20 = (tweetnacl as unknown as {
  lowlevel: { crypto_core_hsalsa20(out: Uint8Array, input: Uint8Array, key: Uint8Array, constant: Uint8Array): void };
}).lowlevel.crypto_core_hsalsa20;
const hsalsaInput = new Uint8Array(16);
const hsalsaConstant = new TextEncoder().encode('expand 32-byte k');

export function deriveBoxSecretKeyFromSeed(seed: Uint8Array): Uint8Array {
  // libsodium crypto_box_seed_keypair uses SHA-512(seed) and takes the first 32 bytes as the scalar.
  return sha512(seed).slice(0, 32);
}

export function deriveBoxPublicKeyFromSeed(seed: Uint8Array): Uint8Array {
  const secretKey = deriveBoxSecretKeyFromSeed(seed);
  return tweetnacl.box.keyPair.fromSecretKey(secretKey).publicKey;
}

export function sealBoxBundle(params: {
  plaintext: Uint8Array;
  recipientPublicKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}): Uint8Array {
  if (params.recipientPublicKey.length !== BOX_BUNDLE_PUBLIC_KEY_BYTES) {
    throw new Error(`Invalid recipient public key length: ${params.recipientPublicKey.length}`);
  }
  if (!isValidBoxBundlePublicKey(params.recipientPublicKey)) {
    throw new Error('Invalid recipient public key: low-order X25519 public keys are rejected');
  }

  const ephSecretKey = params.randomBytes(tweetnacl.box.secretKeyLength);
  if (ephSecretKey.length !== tweetnacl.box.secretKeyLength) {
    throw new Error(`Invalid ephemeral secret key length: ${ephSecretKey.length}`);
  }
  const ephKeyPair = tweetnacl.box.keyPair.fromSecretKey(ephSecretKey);

  const nonce = params.randomBytes(tweetnacl.box.nonceLength);
  if (nonce.length !== tweetnacl.box.nonceLength) {
    throw new Error(`Invalid nonce length: ${nonce.length}`);
  }

  const boxed = tweetnacl.box(params.plaintext, nonce, params.recipientPublicKey, ephSecretKey);

  const out = new Uint8Array(ephKeyPair.publicKey.length + nonce.length + boxed.length);
  out.set(ephKeyPair.publicKey, 0);
  out.set(nonce, ephKeyPair.publicKey.length);
  out.set(boxed, ephKeyPair.publicKey.length + nonce.length);
  return out;
}

export function openBoxBundleWithSecretKey(params: {
  bundle: Uint8Array;
  recipientSecretKey: Uint8Array;
}, keyAgreement?: BoxBundleKeyAgreement): Uint8Array | null {
  const bundle = params.bundle;
  if (bundle.length < BOX_BUNDLE_MIN_BYTES) {
    return null;
  }
  if (params.recipientSecretKey.length !== tweetnacl.box.secretKeyLength) {
    return null;
  }

  const ephemeralPublicKey = bundle.slice(0, BOX_BUNDLE_PUBLIC_KEY_BYTES);
  const nonce = bundle.slice(BOX_BUNDLE_PUBLIC_KEY_BYTES, BOX_BUNDLE_PUBLIC_KEY_BYTES + BOX_BUNDLE_NONCE_BYTES);
  const boxed = bundle.slice(BOX_BUNDLE_PUBLIC_KEY_BYTES + BOX_BUNDLE_NONCE_BYTES);

  // A low-order embedded ephemeral key forces a publicly computable shared
  // secret; reject before any plaintext could be produced.
  if (!isValidBoxBundlePublicKey(ephemeralPublicKey)) return null;

  try {
    if (keyAgreement) {
      const sharedSecret = keyAgreement(ephemeralPublicKey, params.recipientSecretKey);
      const boxKey = new Uint8Array(tweetnacl.secretbox.keyLength);
      try {
        boxHsalsa20(boxKey, hsalsaInput, sharedSecret, hsalsaConstant);
        const opened = tweetnacl.secretbox.open(boxed, nonce, boxKey);
        return opened ? new Uint8Array(opened) : null;
      } finally {
        sharedSecret.fill(0);
        boxKey.fill(0);
      }
    }
    const opened = tweetnacl.box.open(boxed, nonce, ephemeralPublicKey, params.recipientSecretKey);
    return opened ? new Uint8Array(opened) : null;
  } catch {
    return null;
  }
}

export function openBoxBundle(params: {
  bundle: Uint8Array;
  recipientSecretKeyOrSeed: Uint8Array;
}, keyAgreement?: BoxBundleKeyAgreement): Uint8Array | null {
  if (params.recipientSecretKeyOrSeed.length !== tweetnacl.box.secretKeyLength) return null;
  const direct = openBoxBundleWithSecretKey({
    bundle: params.bundle,
    recipientSecretKey: params.recipientSecretKeyOrSeed,
  }, keyAgreement);
  if (direct) return direct;

  // Retain the released CLI seed interpretation only at this compatibility seam.
  const recipientSecretKey = deriveBoxSecretKeyFromSeed(params.recipientSecretKeyOrSeed);
  try {
    return openBoxBundleWithSecretKey({ bundle: params.bundle, recipientSecretKey }, keyAgreement);
  } finally { recipientSecretKey.fill(0); }
}
