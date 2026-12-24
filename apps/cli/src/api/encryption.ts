import { isUtf8 } from 'node:buffer';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  CONTENT_VALUE_MAX_DECODED_BYTES,
  frameContentBytes,
  parseContentValue,
  readContentFrame,
} from '@happier-dev/protocol/crypto/contentByteCodec';
import {
  createCipheriv,
  createDecipheriv,
  createSecretKey,
  randomBytes,
  randomFillSync,
  type KeyObject,
} from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { decodeBase64 as decodeBase64Protocol, encodeBase64 as encodeBase64Protocol } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxPublicKeyFromSeed, openBoxBundle, sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import {
  parseSessionDataKeyValue,
  serializeSessionDataKeyValue,
  SESSION_DATA_KEY_BYTES,
  SESSION_DATA_KEY_NONCE_BYTES,
  SESSION_DATA_KEY_TAG_BYTES,
  type SessionDataKeyCipher,
} from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { stringifySerializedJsonValue } from '@happier-dev/protocol/crypto/serializedJsonValue';
import type { Base64Variant } from '@happier-dev/protocol';

const SESSION_DATA_KEY_CIPHERTEXT_OFFSET = 1 + SESSION_DATA_KEY_NONCE_BYTES;
const SESSION_DATA_KEY_MIN_BUNDLE_BYTES = SESSION_DATA_KEY_CIPHERTEXT_OFFSET + SESSION_DATA_KEY_TAG_BYTES;

// Per-process random seed for the 128-bit keyed key-mutation guard.
// Detects in-place Uint8Array mutation/zeroization without retaining raw key bytes in JS heap.
const keyFingerprintSeed = randomBytes(32);
const keyFpSeed0 = keyFingerprintSeed.readUInt32LE(0);
const keyFpSeed1 = keyFingerprintSeed.readUInt32LE(4);
const keyFpSeed2 = keyFingerprintSeed.readUInt32LE(8);
const keyFpSeed3 = keyFingerprintSeed.readUInt32LE(12);
const keyFpSeed4 = keyFingerprintSeed.readUInt32LE(16);
const keyFpSeed5 = keyFingerprintSeed.readUInt32LE(20);
const keyFpSeed6 = keyFingerprintSeed.readUInt32LE(24);
const keyFpSeed7 = keyFingerprintSeed.readUInt32LE(28);
keyFingerprintSeed.fill(0);

type CachedAes256Key = Readonly<{
  keyObject: KeyObject;
  h0: number;
  h1: number;
  h2: number;
  h3: number;
}>;

const aes256KeyCache = new WeakMap<Uint8Array, CachedAes256Key>();

function getAes256KeyObject(dataKey: Uint8Array): KeyObject {
  let h0 = keyFpSeed0;
  let h1 = keyFpSeed1;
  let h2 = keyFpSeed2;
  let h3 = keyFpSeed3;
  for (let i = 0; i < SESSION_DATA_KEY_BYTES; i += 4) {
    const word = (dataKey[i]! | (dataKey[i + 1]! << 8) | (dataKey[i + 2]! << 16) | (dataKey[i + 3]! << 24)) >>> 0;
    h0 = Math.imul(h0 ^ word, 0x9e3779b1) >>> 0;
    h1 = Math.imul(h1 ^ ((word + keyFpSeed4) >>> 0), 0x85ebca77) >>> 0;
    h2 = Math.imul(h2 ^ (word ^ keyFpSeed5), 0xc2b2ae3d) >>> 0;
    h3 = Math.imul(h3 ^ ((word + keyFpSeed6) >>> 0), 0x27d4eb2f) >>> 0;
    h0 = ((h0 << 13) | (h0 >>> 19)) >>> 0;
    h1 = ((h1 << 17) | (h1 >>> 15)) >>> 0;
    h2 = ((h2 << 11) | (h2 >>> 21)) >>> 0;
    h3 = ((h3 << 7) | (h3 >>> 25)) >>> 0;
  }
  const f0 = (h0 ^ keyFpSeed7) >>> 0;
  const f1 = (h1 ^ keyFpSeed0) >>> 0;
  const f2 = (h2 ^ keyFpSeed1) >>> 0;
  const f3 = (h3 ^ keyFpSeed2) >>> 0;

  const cached = aes256KeyCache.get(dataKey);
  if (cached && cached.h0 === f0 && cached.h1 === f1 && cached.h2 === f2 && cached.h3 === f3) {
    return cached.keyObject;
  }
  const keyObject = createSecretKey(dataKey);
  aes256KeyCache.set(dataKey, { keyObject, h0: f0, h1: f1, h2: f2, h3: f3 });
  return keyObject;
}

function resolveAes256CipherKey(dataKey: Uint8Array): KeyObject | Uint8Array {
  return dataKey.length === SESSION_DATA_KEY_BYTES ? getAes256KeyObject(dataKey) : dataKey;
}

function decodeUtf8Fatal(bytes: Uint8Array): string | null {
  if (!isUtf8(bytes)) return null;
  const start = bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  if (Buffer.isBuffer(bytes)) {
    return start === 0 ? bytes.toString('utf8') : bytes.toString('utf8', start);
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset + start, bytes.byteLength - start).toString('utf8');
}

function decodeContentBytesNode(frame: Uint8Array): DecryptionResult {
  const content = readContentFrame(frame);
  if (content.status !== 'ready') return content;
  try {
    const bytes = content.encoding === 'gzip'
      ? gunzipSync(content.bytes, { maxOutputLength: CONTENT_VALUE_MAX_DECODED_BYTES })
      : content.bytes;
    if (bytes.byteLength > CONTENT_VALUE_MAX_DECODED_BYTES) return { status: 'invalid_payload' };
    const decoded = decodeUtf8Fatal(bytes);
    return decoded === null ? { status: 'invalid_payload' } : parseContentValue(decoded);
  } catch {
    return { status: 'invalid_payload' };
  }
}

function decodeRawLegacyContentBytesNode(bytes: Uint8Array): DecryptionResult {
  const decoded = decodeUtf8Fatal(bytes);
  return decoded === null ? { status: 'invalid_payload' } : parseContentValue(decoded);
}

/**
 * Encode a Uint8Array to base64 string
 * @param buffer - The buffer to encode
 * @param variant - The encoding variant ('base64' or 'base64url')
 */
export function encodeBase64(buffer: Uint8Array, variant: Base64Variant = 'base64'): string {
  return encodeBase64Protocol(buffer, variant);
}

/**
 * Encode a Uint8Array to base64url string (URL-safe base64)
 * Base64URL uses '-' instead of '+', '_' instead of '/', and removes padding
 */
export function encodeBase64Url(buffer: Uint8Array): string {
  return encodeBase64Protocol(buffer, 'base64url');
}

/**
 * Decode a base64 string to a Uint8Array
 * @param base64 - The base64 string to decode
 * @param variant - The encoding variant ('base64' or 'base64url')
 * @returns The decoded Uint8Array
 */
export function decodeBase64(base64: string, variant: Base64Variant = 'base64'): Uint8Array {
  return decodeBase64Protocol(base64, variant);
}



/**
 * Generate secure random bytes
 */
export function getRandomBytes(size: number): Uint8Array {
  if (size === 0) return new Uint8Array(0);
  if (size < 0 || !Number.isInteger(size)) return new Uint8Array(randomBytes(size));
  return randomFillSync(new Uint8Array(size));
}

export function libsodiumPublicKeyFromSecretKey(seed: Uint8Array): Uint8Array {
  return deriveBoxPublicKeyFromSeed(seed);
}

export function libsodiumEncryptForPublicKey(data: Uint8Array, recipientPublicKey: Uint8Array): Uint8Array {
  return sealBoxBundle({
    plaintext: data,
    recipientPublicKey,
    randomBytes: getRandomBytes,
  });
}

export function libsodiumDecryptForSecretKey(
  encryptedBundle: Uint8Array,
  recipientSecretKeyOrSeed: Uint8Array
): Uint8Array | null {
  return openBoxBundle({
    bundle: encryptedBundle,
    recipientSecretKeyOrSeed,
  });
}

/**
 * Encrypt data using the secret key
 * @param data - The data to encrypt
 * @param secret - The secret key to use for encryption
 * @returns The encrypted data
 */
function encryptLegacyWithNonce(data: unknown, secret: Uint8Array, nonce: Uint8Array): Uint8Array {
  return encryptLegacyBytes(Buffer.from(stringifySerializedJsonValue(data), 'utf8'), secret, nonce);
}

function encryptLegacyBytes(plaintext: Uint8Array, secret: Uint8Array, nonce: Uint8Array): Uint8Array {
  if (nonce.length !== tweetnacl.secretbox.nonceLength) {
    throw new Error(`Legacy encryption nonce must be ${tweetnacl.secretbox.nonceLength} bytes`);
  }
  const encrypted = tweetnacl.secretbox(plaintext, nonce, secret);
  const result = new Uint8Array(nonce.length + encrypted.length);
  result.set(nonce);
  result.set(encrypted, nonce.length);
  return result;
}

export function encryptLegacy(data: any, secret: Uint8Array): Uint8Array {
  return encryptLegacyWithNonce(data, secret, getRandomBytes(tweetnacl.secretbox.nonceLength));
}

export type DecryptionResult =
  | Readonly<{ status: 'authenticated'; value: unknown }>
  | Readonly<{ status: 'authentication_failed' | 'unsupported' | 'invalid_payload' }>;


/**
 * Decrypt data using the secret key
 * @param data - The data to decrypt
 * @param secret - The secret key to use for decryption
 * @returns The decrypted data
 */
export function decryptLegacy(data: Uint8Array, secret: Uint8Array): any | null {
  const result = decryptLegacyResult(data, secret);
  return result.status === 'authenticated' ? result.value : null;
}

export function decryptLegacyResult(data: Uint8Array, secret: Uint8Array): DecryptionResult {
  if (data.length < tweetnacl.secretbox.nonceLength + tweetnacl.secretbox.overheadLength
    || secret.length !== tweetnacl.secretbox.keyLength) {
    return { status: 'unsupported' };
  }
  const nonce = data.subarray(0, tweetnacl.secretbox.nonceLength);
  const encrypted = data.subarray(tweetnacl.secretbox.nonceLength);
  const decrypted = tweetnacl.secretbox.open(encrypted, nonce, secret);
  if (!decrypted) {
    return { status: 'authentication_failed' };
  }
  return decrypted[0] === 0 || decrypted[0] === 1
    ? decodeContentBytesNode(decrypted)
    : decodeRawLegacyContentBytesNode(decrypted);
}

/**
 * Encrypt data using AES-256-GCM with the data encryption key
 * @param data - The data to encrypt
 * @param dataKey - The 32-byte AES-256 key
 * @returns The encrypted data bundle (nonce + ciphertext + auth tag)
 */
function encryptWithDataKeyAndNonce(data: unknown, dataKey: Uint8Array, nonce?: Uint8Array): Uint8Array {
  return encryptDataKeyBytes(serializeSessionDataKeyValue(data), dataKey, nonce, 0);
}

function encryptDataKeyBytes(
  plaintext: Uint8Array | string,
  dataKey: Uint8Array,
  nonce: Uint8Array | undefined,
  version: 0 | 1,
): Uint8Array {
  if (nonce !== undefined && nonce.length !== SESSION_DATA_KEY_NONCE_BYTES) {
    throw new Error('Data-key encryption nonce must be 12 bytes');
  }
  const plaintextLength = typeof plaintext === 'string' ? Buffer.byteLength(plaintext, 'utf8') : plaintext.byteLength;
  const bundle = new Uint8Array(SESSION_DATA_KEY_MIN_BUNDLE_BYTES + plaintextLength);
  bundle[0] = version;
  const activeNonce = bundle.subarray(1, SESSION_DATA_KEY_CIPHERTEXT_OFFSET);
  if (nonce === undefined) {
    randomFillSync(activeNonce);
  } else {
    activeNonce.set(nonce);
  }

  const cipher = createCipheriv('aes-256-gcm', resolveAes256CipherKey(dataKey), activeNonce);
  const updated = typeof plaintext === 'string' ? cipher.update(plaintext, 'utf8') : cipher.update(plaintext);
  const finalChunk = cipher.final();
  const authTag = cipher.getAuthTag();

  const ciphertextLength = updated.length + finalChunk.length;
  if (ciphertextLength === plaintextLength) {
    bundle.set(updated, SESSION_DATA_KEY_CIPHERTEXT_OFFSET);
    if (finalChunk.length !== 0) {
      bundle.set(finalChunk, SESSION_DATA_KEY_CIPHERTEXT_OFFSET + updated.length);
    }
    bundle.set(authTag, SESSION_DATA_KEY_CIPHERTEXT_OFFSET + ciphertextLength);
    return bundle;
  }

  const fallback = new Uint8Array(SESSION_DATA_KEY_MIN_BUNDLE_BYTES + ciphertextLength);
  fallback[0] = version;
  fallback.set(activeNonce, 1);
  fallback.set(updated, SESSION_DATA_KEY_CIPHERTEXT_OFFSET);
  if (finalChunk.length !== 0) {
    fallback.set(finalChunk, SESSION_DATA_KEY_CIPHERTEXT_OFFSET + updated.length);
  }
  fallback.set(authTag, SESSION_DATA_KEY_CIPHERTEXT_OFFSET + ciphertextLength);
  return fallback;
}

/** Seal raw binary bytes into a V0 AES-256-GCM session data-key bundle. */
export function sealDataKeyRawBytesV0(plaintext: Uint8Array, dataKey: Uint8Array): Uint8Array {
  return encryptDataKeyBytes(plaintext, dataKey, undefined, 0);
}

/** Open raw binary bytes from a V0 AES-256-GCM session data-key bundle. */
export function openDataKeyRawBytesV0(bundle: Uint8Array, dataKey: Uint8Array): Uint8Array | null {
  if (
    bundle.length < SESSION_DATA_KEY_MIN_BUNDLE_BYTES
    || bundle[0] !== 0
    || dataKey.length !== SESSION_DATA_KEY_BYTES
  ) {
    return null;
  }
  const tagOffset = bundle.length - SESSION_DATA_KEY_TAG_BYTES;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      getAes256KeyObject(dataKey),
      bundle.subarray(1, SESSION_DATA_KEY_CIPHERTEXT_OFFSET),
    );
    decipher.setAuthTag(bundle.subarray(tagOffset));
    const updated = decipher.update(bundle.subarray(SESSION_DATA_KEY_CIPHERTEXT_OFFSET, tagOffset));
    const finalChunk = decipher.final();
    const decrypted = finalChunk.length === 0 ? updated : Buffer.concat([updated, finalChunk]);
    return new Uint8Array(decrypted);
  } catch {
    return null;
  }
}

/** Seal JSON using the shared authenticated content-byte frame. */
function encryptFramedContent(
  key: Uint8Array,
  variant: 'legacy' | 'dataKey',
  value: unknown,
  nonceForPlaintext?: (plaintext: Uint8Array) => Uint8Array,
): Uint8Array {
  const raw = Buffer.from(stringifySerializedJsonValue(value), 'utf8');
  const plaintext = frameContentBytes(raw, gzipSync(raw));
  const nonce = nonceForPlaintext?.(plaintext);
  return variant === 'legacy'
    ? encryptLegacyBytes(plaintext, key, nonce ?? getRandomBytes(tweetnacl.secretbox.nonceLength))
    : encryptDataKeyBytes(plaintext, key, nonce, 1);
}

/** SessionMessage writes opt in independently of transient RPC negotiation. */
export const encryptSessionMessage = encryptFramedContent;

export function encryptWithDataKey(data: any, dataKey: Uint8Array): Uint8Array {
  return encryptWithDataKeyAndNonce(data, dataKey);
}

/**
 * Encrypts with a keyed, content-bound nonce derived by the caller. Never pass
 * an unkeyed or reusable nonce through this narrow idempotent-retry boundary.
 */
export function encryptWithDerivedNonce(
  key: Uint8Array,
  variant: 'legacy' | 'dataKey',
  data: any,
  nonce: Uint8Array,
): Uint8Array {
  return variant === 'legacy'
    ? encryptLegacyWithNonce(data, key, nonce)
    : encryptWithDataKeyAndNonce(data, key, nonce);
}

/**
 * Decrypt data using AES-256-GCM with the data encryption key
 * @param bundle - The encrypted data bundle
 * @param dataKey - The 32-byte AES-256 key
 * @returns The decrypted data or null if decryption fails
 */
export function decryptWithDataKey(bundle: Uint8Array, dataKey: Uint8Array): any | null {
  const result = decryptWithDataKeyResult(bundle, dataKey);
  return result.status === 'authenticated' ? result.value : null;
}

export function decryptWithDataKeyResult(bundle: Uint8Array, dataKey: Uint8Array): DecryptionResult {
  if (
    bundle.length < SESSION_DATA_KEY_MIN_BUNDLE_BYTES
    || (bundle[0] !== 0 && bundle[0] !== 1)
    || dataKey.length !== SESSION_DATA_KEY_BYTES
  ) {
    return { status: 'unsupported' };
  }
  const version = bundle[0];
  const tagOffset = bundle.length - SESSION_DATA_KEY_TAG_BYTES;
  let decrypted: Buffer;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      getAes256KeyObject(dataKey),
      bundle.subarray(1, SESSION_DATA_KEY_CIPHERTEXT_OFFSET),
    );
    decipher.setAuthTag(bundle.subarray(tagOffset));

    const updated = decipher.update(bundle.subarray(SESSION_DATA_KEY_CIPHERTEXT_OFFSET, tagOffset));
    const finalChunk = decipher.final();
    decrypted = finalChunk.length === 0 ? updated : Buffer.concat([updated, finalChunk]);

  } catch {
    return { status: 'authentication_failed' };
  }
  return version === 1
    ? decodeContentBytesNode(decrypted)
    : parseSessionDataKeyValue(decrypted.toString('utf8'));
}

export function encrypt(
  key: Uint8Array,
  variant: 'legacy' | 'dataKey',
  data: any,
  contentVersion?: 1,
): Uint8Array {
  if (contentVersion === 1) return encryptFramedContent(key, variant, data);
  if (variant === 'legacy') {
    return encryptLegacy(data, key);
  } else {
    return encryptWithDataKey(data, key);
  }
}

export function decrypt(key: Uint8Array, variant: 'legacy' | 'dataKey', data: Uint8Array): any | null {
  const result = decryptResult(key, variant, data);
  return result.status === 'authenticated' ? result.value : null;
}

export function decryptResult(key: Uint8Array, variant: 'legacy' | 'dataKey', data: Uint8Array): DecryptionResult {
  return variant === 'legacy' ? decryptLegacyResult(data, key) : decryptWithDataKeyResult(data, key);
}

/** Node AES-GCM for Protocol owners that seal JSON under a data key. */
export function createSessionDataKeyCipher(key: Uint8Array): SessionDataKeyCipher {
  return {
    seal: async value => encodeBase64(encrypt(key, 'dataKey', value)),
    open: async sealed => {
      try { return decryptResult(key, 'dataKey', decodeBase64(sealed)); }
      catch { return { status: 'authentication_failed' }; }
    },
  };
}

/**
 * Generate authentication challenge response
 */
export function authChallenge(secret: Uint8Array): {
  challenge: Uint8Array
  publicKey: Uint8Array
  signature: Uint8Array
} {
  const keypair = tweetnacl.sign.keyPair.fromSeed(secret);
  const challenge = getRandomBytes(32);
  const signature = tweetnacl.sign.detached(challenge, keypair.secretKey);

  return {
    challenge,
    publicKey: keypair.publicKey,
    signature
  };
}
