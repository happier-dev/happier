import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64 } from './base64.js';
import { BOX_BUNDLE_PUBLIC_KEY_BYTES } from './boxBundleFormat.js';
import { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';
import { XWING_DRAFT11_SEED_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';
import { pqcWriterActivationEnabled } from './pqcWriterActivation.js';
import { createXWingDraft11Recipient, readXWingDraft11PublicKeyBase64 } from './xWingDraft11.js';

export type HomeEnrollmentTokenRecipientProfile = 'box-bundle' | 'xwing-other';

export function getHomeEnrollmentTokenRecipientProfile(): HomeEnrollmentTokenRecipientProfile {
  return pqcWriterActivationEnabled ? 'xwing-other' : 'box-bundle';
}

type RequesterKeyPair = Readonly<{ publicKey: Uint8Array; secretKey: Uint8Array }>;

type EnrollmentPublicKey = Readonly<{
  profile: HomeEnrollmentTokenRecipientProfile;
  publicKey: Uint8Array;
}>;

/** Recognize the format of an already authenticated requester key. Admission selects the writer separately. */
export function readHomeEnrollmentTokenRecipient(value: string): EnrollmentPublicKey | null {
  if (value.length === 4 * Math.ceil(BOX_BUNDLE_PUBLIC_KEY_BYTES / 3)) {
    try {
      const publicKey = decodeBase64(value, 'base64');
      if (isValidBoxBundlePublicKey(publicKey) && encodeBase64(publicKey, 'base64') === value) {
        return { profile: 'box-bundle', publicKey };
      }
    } catch { /* Invalid encoded key. */ }
    return null;
  }
  const publicKey = readXWingDraft11PublicKeyBase64(value);
  return publicKey ? { profile: 'xwing-other', publicKey } : null;
}

export async function createHomeEnrollmentTokenRecipient(
  profile: HomeEnrollmentTokenRecipientProfile,
  randomBytes: (length: number) => Uint8Array,
): Promise<RequesterKeyPair> {
  if (profile === 'xwing-other') return await createXWingDraft11Recipient(randomBytes(XWING_DRAFT11_SEED_BYTES));
  return tweetnacl.box.keyPair.fromSecretKey(randomBytes(tweetnacl.box.secretKeyLength));
}
