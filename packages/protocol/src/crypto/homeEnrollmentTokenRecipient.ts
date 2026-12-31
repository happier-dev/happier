import { decodeBase64, encodeBase64 } from './base64.js';
import { XWING_DRAFT11_SEED_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';
import { createXWingDraft11Recipient, readXWingDraft11PublicKeyBase64 } from './xWingDraft11.js';

type RequesterKeyPair = Readonly<{ publicKey: Uint8Array; secretKey: Uint8Array }>;

type EnrollmentPublicKey = Readonly<{
  publicKey: Uint8Array;
}>;

/** Recognize the current authenticated requester key. Admission selects the writer separately. */
export function readHomeEnrollmentTokenRecipient(value: string): EnrollmentPublicKey | null {
  const publicKey = readXWingDraft11PublicKeyBase64(value);
  return publicKey ? { publicKey } : null;
}

export async function createHomeEnrollmentTokenRecipient(
  randomBytes: (length: number) => Uint8Array,
): Promise<RequesterKeyPair> {
  return await createXWingDraft11Recipient(randomBytes(XWING_DRAFT11_SEED_BYTES));
}
