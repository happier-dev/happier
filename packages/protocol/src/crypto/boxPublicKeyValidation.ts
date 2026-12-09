import { hexToBytes, isBytes } from '@noble/hashes/utils.js';

import { BOX_BUNDLE_PUBLIC_KEY_BYTES } from './boxBundleFormat.js';

// Low-order X25519 u-coordinates, including the non-canonical encodings p and
// p+1. The input's high bit is ignored as required by RFC 7748 §5.
// https://github.com/jedisct1/libsodium/blob/1.0.20-RELEASE/src/libsodium/crypto_scalarmult/curve25519/ref10/x25519_ref10.c
const LOW_ORDER_ENCODINGS = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
  '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
].map(hexToBytes);

/** Rejects malformed X25519 encodings and low-order public keys. */
export function isValidBoxBundlePublicKey(publicKey: Uint8Array): boolean {
  if (!isBytes(publicKey) || publicKey.length !== BOX_BUNDLE_PUBLIC_KEY_BYTES) return false;

  const lastByteIndex = BOX_BUNDLE_PUBLIC_KEY_BYTES - 1;
  const lastByte = publicKey[lastByteIndex] & 0x7f;
  let matches = 0;
  // Compare all bytes of all encodings. Each difference is in [0, 255],
  // so subtracting one produces a negative value only for an exact match.
  for (const encoding of LOW_ORDER_ENCODINGS) {
    let difference = lastByte ^ encoding[lastByteIndex];
    for (let index = 0; index < lastByteIndex; index++) {
      difference |= publicKey[index] ^ encoding[index];
    }
    matches |= (difference - 1) >>> 31;
  }
  return matches === 0;
}
