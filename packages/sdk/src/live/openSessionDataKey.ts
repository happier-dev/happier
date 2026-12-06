import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { SessionContentEncryption } from '@happier-dev/sync-client';

import { HappierTransportError } from '../errors.js';

/** The viewer envelope is opened with Account content material, never a Machine bootstrap key. */
export function openSessionDataKey(envelope: unknown, contentKey: Uint8Array, contentRoot?: Uint8Array): Uint8Array {
  const locked = () => new HappierTransportError('The Session data key could not be opened.', { code: 'session_content_locked' });
  if (typeof envelope !== 'string') throw locked();
  let bytes: Uint8Array;
  try { bytes = decodeBase64(envelope, 'base64'); }
  catch { throw locked(); }

  let key: Uint8Array | null;
  if (readEncryptedDataKeyEnvelopeV1Tag(bytes) === ENCRYPTED_DATA_KEY_SELF_TAG) {
    if (!contentRoot) throw new HappierTransportError('Reissue this API token with encrypted Account content access to open this Session.', {
      code: 'api_token_content_reissue_required',
    });
    key = openEncryptedDataKeyEnvelopeV1({ envelope: bytes, purpose: 'session', contentRoot });
  } else {
    key = openEncryptedDataKeyEnvelopeV1({ envelope: bytes, recipientSecretKeyOrSeed: contentKey });
  }
  if (!key) throw locked();
  return key;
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
