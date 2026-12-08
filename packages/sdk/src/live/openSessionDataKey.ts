import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { SessionContentEncryption } from '@happier-dev/sync-client';

import { HappierTransportError } from '../errors.js';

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
    if (!contentRoot) throw new HappierTransportError('Reissue this API token with encrypted Account content access to open this Session.', {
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

export function createSessionContentEncryption(key: Uint8Array): SessionContentEncryption {
  return {
    encryptRaw: async (value) => encodeBase64(await sealSessionDataKeyBundleV0(value, key), 'base64'),
    decryptRaw: async (value) => {
      const result = await openSessionDataKeyBundleV0(decodeBase64(value, 'base64'), key);
      return result.status === 'authenticated' ? result.value : null;
    },
  };
}
