import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { decodeContentValueWeb } from '@happier-dev/protocol/crypto/contentByteCodecWeb';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import {
  frameSessionDataKeyBundle,
  parseSessionDataKeyValue,
  readSessionDataKeyBundle,
  serializeSessionDataKeyValue,
  SESSION_DATA_KEY_BYTES,
  SESSION_DATA_KEY_NONCE_BYTES,
} from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { XWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingBoxV1';
import type { SessionContentEncryption } from '@happier-dev/sync-client';

import { HappierTransportError } from '../errors.js';
import { openAccountRecipientDataKeyEnvelope } from '../openAccountRecipientDataKeyEnvelope.js';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

type SessionDataKeyMaterial = Readonly<{
  /** Incumbent Account content key, named by the existing SDK credential contract. */
  machineKey: Uint8Array;
  /** Rooted custody supplied by the admitted credential owner. */
  contentRoot?: Uint8Array;
}>;

/** Opens the viewer envelope with the credential admitted for that projection. */
export async function openSessionDataKey(
  envelope: unknown, material: SessionDataKeyMaterial, signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted();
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
      : await openAccountRecipientDataKeyEnvelope(bytes, contentRoot, 'session', signal);
  }
  return requireSessionDataKey(key, signal);
}

const locked = () => new HappierTransportError('The Session data key could not be opened.', { code: 'session_content_locked' });

function requireSessionDataKey(key: Uint8Array | null, signal?: AbortSignal): Uint8Array {
  if (signal?.aborted) {
    key?.fill(0);
    signal.throwIfAborted();
  }
  if (!key) throw locked();
  return key;
}

/** Opens the copy sealed to one Embed for one Session. Any other envelope means the owner has delivered none. */
export async function openEmbedSessionDataKey(
  envelope: unknown,
  embed: Readonly<{ recipient: XWingDraft11Recipient; serverIdentityId: string; accountId: string; tokenId: string; sessionId: string }>,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const bytes = typeof envelope === 'string' ? decodeEncryptedDataKeyEnvelopeV1Base64(envelope) : null;
  if (bytes?.[0] !== ENCRYPTED_DATA_KEY_OTHER_TAG) throw locked();
  const [{ loadXWingDraft11 }, { createSessionEmbedRecipientContextV1 }] = await Promise.all([
    import('@happier-dev/protocol/crypto/xWingDraft11'),
    import('@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes'),
  ]);
  return requireSessionDataKey(openEncryptedDataKeyEnvelopeV1({ envelope: bytes, recipient: embed.recipient,
    context: createSessionEmbedRecipientContextV1(embed), purpose: 'session', kem: await loadXWingDraft11() }), signal);
}

export async function openSharedMachineDataKey(
  envelope: string, contentRoot: Uint8Array, signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const bytes = decodeEncryptedDataKeyEnvelopeV1Base64(envelope);
  return bytes?.[0] === ENCRYPTED_DATA_KEY_OTHER_TAG
    ? await openAccountRecipientDataKeyEnvelope(bytes, contentRoot, 'machine', signal) : null;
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
  // Without the browser's type name, because Node programs read this file too.
  type Key = Parameters<typeof globalThis.crypto.subtle.encrypt>[1];
  let importedKeyPromise: Promise<Key> | undefined;
  const getCryptoKey = (): Promise<Key> => {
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
      const result = parts.version === 1
        ? await decodeContentValueWeb(plaintext)
        : parseSessionDataKeyValue(utf8Decoder.decode(plaintext));
      return result.status === 'authenticated' ? result.value : null;
    },
  };
}
