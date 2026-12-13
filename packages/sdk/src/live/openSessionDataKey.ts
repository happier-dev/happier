import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
  frameSessionDataKeyBundle,
  parseSessionDataKeyValue,
  readSessionDataKeyBundle,
  serializeSessionDataKeyValue,
  SESSION_DATA_KEY_BYTES,
  SESSION_DATA_KEY_NONCE_BYTES,
} from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { SessionContentEncryption } from '@happier-dev/sync-client';

import { HappierTransportError } from '../errors.js';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

type SessionDataKeyMaterial = Readonly<{
  /** Incumbent Account content key, named by the existing SDK credential contract. */
  machineKey: Uint8Array;
  /** Rooted custody supplied by the admitted credential owner. */
  contentRoot?: Uint8Array;
}>;

/** The viewer envelope is opened only with the Account's scoped content material. */
export async function openSessionDataKey(
  envelope: unknown, material: SessionDataKeyMaterial, signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const locked = () => new HappierTransportError('The Session data key could not be opened.', { code: 'session_content_locked' });
  const bytes = typeof envelope === 'string' ? decodeEncryptedDataKeyEnvelopeV1Base64(envelope) : null;
  if (!bytes) throw locked();

  const contentRoot = material.contentRoot;
  const tag = bytes[0];
  let key: Uint8Array | null;
  if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    key = openEncryptedDataKeyEnvelopeV1({ envelope: bytes, recipientSecretKeyOrSeed: material.machineKey });
  } else {
    if (!contentRoot) throw new HappierTransportError(API_TOKEN_ENCRYPTED_CONTENT_REFUSAL, {
      code: 'api_token_content_reissue_required',
    });
    key = tag === ENCRYPTED_DATA_KEY_SELF_TAG
      ? openEncryptedDataKeyEnvelopeV1({ envelope: bytes, contentRoot, purpose: 'session' })
      : await openOtherSessionDataKey(bytes, contentRoot, signal);
  }
  if (signal?.aborted) {
    key?.fill(0);
    signal.throwIfAborted();
  }
  if (!key) throw locked();
  return key;
}

async function openOtherSessionDataKey(
  envelope: Uint8Array, contentRoot: Uint8Array, signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const seed = deriveAccountXWingSeedV1(contentRoot);
  try {
    const kem = await loadXWingDraft11();
    signal?.throwIfAborted();
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      signal?.throwIfAborted();
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipient, kem, purpose: 'session' });
    } finally { recipient.secretKey.fill(0); }
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally { seed.fill(0); }
}

function webCryptoBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = bytes.buffer;
  if (buffer instanceof ArrayBuffer && !('resizable' in buffer && buffer.resizable)) {
    return new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength);
  }
  return new Uint8Array(bytes);
}

/** Reuse one non-extractable WebCrypto AES-GCM key across encrypt/decrypt calls for this Session. */
export function createSessionContentEncryption(key: Uint8Array): SessionContentEncryption {
  let importedKeyPromise: Promise<CryptoKey> | undefined;
  const getCryptoKey = (): Promise<CryptoKey> => {
    if (!importedKeyPromise) {
      importedKeyPromise = globalThis.crypto.subtle
        .importKey('raw', webCryptoBytes(key), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
        .catch((error) => {
          importedKeyPromise = undefined;
          throw error;
        });
    }
    return importedKeyPromise;
  };

  return {
    encryptRaw: async (value) => {
      if (key.length !== SESSION_DATA_KEY_BYTES) {
        throw new Error('Session data-key encryption requires a 32-byte key');
      }
      const cryptoKey = await getCryptoKey();
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(SESSION_DATA_KEY_NONCE_BYTES));
      const plaintext = utf8Encoder.encode(serializeSessionDataKeyValue(value));
      const ciphertext = new Uint8Array(
        await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, webCryptoBytes(plaintext)),
      );
      const payload = new Uint8Array(iv.length + ciphertext.length);
      payload.set(iv, 0);
      payload.set(ciphertext, iv.length);
      return encodeBase64(frameSessionDataKeyBundle(payload, 0), 'base64');
    },
    decryptRaw: async (value) => {
      const bundle = decodeBase64(value, 'base64');
      if (bundle[0] !== 0) return null;
      const parts = readSessionDataKeyBundle(bundle);
      if (parts.status !== 'ready' || key.length !== SESSION_DATA_KEY_BYTES) return null;
      if (parts.payload.byteLength < SESSION_DATA_KEY_NONCE_BYTES) return null;
      let plaintext: Uint8Array;
      try {
        const cryptoKey = await getCryptoKey();
        const iv = webCryptoBytes(parts.payload.subarray(0, SESSION_DATA_KEY_NONCE_BYTES));
        const ciphertext = webCryptoBytes(parts.payload.subarray(SESSION_DATA_KEY_NONCE_BYTES));
        plaintext = new Uint8Array(
          await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, ciphertext),
        );
      } catch {
        return null;
      }
      const result = parseSessionDataKeyValue(utf8Decoder.decode(plaintext));
      return result.status === 'authenticated' ? result.value : null;
    },
  };
}
