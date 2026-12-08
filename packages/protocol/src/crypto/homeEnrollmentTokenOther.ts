import { decodeBase64, encodeBase64 } from './base64.js';
import { createCanonicalJsonSigningInput } from './canonicalJson.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';
import { openXWingBoxV1WithPortableKem, sealXWingBoxV1, type XWingBoxOpener, type XWingDraft11Recipient } from './xWingBoxV1.js';
import { loadXWingDraft11 } from './xWingDraft11.js';

type HomeEnrollmentTokenPurpose = 'qr-token' | 'home-directory-approval';

export type HomeEnrollmentTokenAdmission = Readonly<{
  homeId: string;
  accountId: string;
  admissionId: string;
}>;

const utf8 = new TextEncoder();

function createContext({ homeId, accountId, admissionId }: HomeEnrollmentTokenAdmission): Uint8Array {
  return utf8.encode(createCanonicalJsonSigningInput({ homeId, accountId, admissionId, direction: 'home-to-requester' }));
}

type HomeEnrollmentTokenProfile = Readonly<{
  purpose: HomeEnrollmentTokenPurpose;
  admission: HomeEnrollmentTokenAdmission;
  maxPlaintextBytes: number;
}>;

export function decodeHomeEnrollmentTokenOtherEnvelope(
  value: string,
  encoding: 'base64' | 'base64url',
  maxPlaintextBytes: number,
): Uint8Array | null {
  if (value.length > 4 * Math.ceil((XWING_BOX_V1_OVERHEAD_BYTES + maxPlaintextBytes) / 3)) return null;
  try {
    const envelope = decodeBase64(value, encoding);
    return isHomeEnrollmentTokenEnvelope(envelope, maxPlaintextBytes) && encodeBase64(envelope, encoding) === value
      ? envelope
      : null;
  } catch {
    return null;
  }
}

function isHomeEnrollmentTokenEnvelope(envelope: Uint8Array, maxPlaintextBytes: number): boolean {
  const size = envelope.byteLength - XWING_BOX_V1_OVERHEAD_BYTES;
  return envelope[0] === ENCRYPTED_DATA_KEY_OTHER_TAG && size > 0 && size <= maxPlaintextBytes;
}

export async function sealHomeEnrollmentTokenOther(params: HomeEnrollmentTokenProfile & Readonly<{
  plaintext: Uint8Array;
  recipientPublicKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<Uint8Array> {
  if (params.plaintext.byteLength === 0 || params.plaintext.byteLength > params.maxPlaintextBytes) {
    throw new Error('Invalid Home enrollment token plaintext length');
  }
  return sealXWingBoxV1({
    ...params,
    context: createContext(params.admission),
    kem: await loadXWingDraft11(),
  });
}

export async function openHomeEnrollmentTokenOther(params: HomeEnrollmentTokenProfile & Readonly<{
  envelope: Uint8Array;
  recipient: XWingDraft11Recipient;
}>, openBox: XWingBoxOpener = openXWingBoxV1WithPortableKem): Promise<Uint8Array | null> {
  if (!isHomeEnrollmentTokenEnvelope(params.envelope, params.maxPlaintextBytes)) return null;
  const { envelope, recipient, purpose, admission } = params;
  return openBox({ envelope, recipient, purpose, context: createContext(admission) });
}
