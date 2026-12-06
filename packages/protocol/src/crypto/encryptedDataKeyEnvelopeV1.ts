import tweetnacl from 'tweetnacl';

import { decodeBase64, readCanonicalPaddedBase64DecodedLength } from './base64.js';
import { openBoxBundle, sealBoxBundle } from './boxBundle.js';
import { openXWingBoxV1, sealXWingBoxV1, type XWingBoxDigest, type XWingDraft11Kem, type XWingDraft11Recipient } from './xWingBoxV1.js';
import {
  ENCRYPTED_DATA_KEY_ENVELOPE_SUITES,
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES,
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_VERSION_BYTE,
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  ENCRYPTED_DATA_KEY_SELF_TAG,
  ENCRYPTED_DATA_KEY_V1_BYTES,
} from './encryptedDataKeyEnvelopeFormatV1.js';
import {
  deriveDataKeySelfWrappingKeyV1,
  type EncryptedDataKeyPurpose,
} from './keyDerivation.js';

export {
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES,
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_VERSION_BYTE,
  ENCRYPTED_DATA_KEY_V1_BYTES,
};

export type EncryptedDataKeyEnvelopeTag = keyof typeof ENCRYPTED_DATA_KEY_ENVELOPE_SUITES;

export type EncryptedDataKeyEnvelopeV1 = Readonly<{
  tag: EncryptedDataKeyEnvelopeTag;
  encryptedDataKey: Uint8Array<ArrayBuffer>;
}>;

export function readEncryptedDataKeyEnvelopeV1Tag(envelope: Uint8Array): EncryptedDataKeyEnvelopeTag | null {
  const tag = envelope[0] as EncryptedDataKeyEnvelopeTag;
  return ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[tag]?.bytes === envelope.byteLength ? tag : null;
}

/** Used by predecessor writers until their recipient and custody admission switches. */
export function isLegacyEncryptedDataKeyEnvelopeV1(envelope: Uint8Array): boolean {
  return readEncryptedDataKeyEnvelopeV1Tag(envelope) === ENCRYPTED_DATA_KEY_LEGACY_TAG;
}

/** Checks the exact tag and length before a stored or incoming envelope reaches an opener. */
export function parseEncryptedDataKeyEnvelopeV1(
  envelope: Uint8Array,
): EncryptedDataKeyEnvelopeV1 | null {
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  return tag === null ? null : { tag, encryptedDataKey: new Uint8Array(envelope) };
}

const envelopeEncodedLengths = new Set(Object.values(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES)
  .map(({ bytes }) => 4 * Math.ceil(bytes / 3)));

/** Bounds canonical padded inputs before scanning or allocating envelope bytes. */
export function decodeEncryptedDataKeyEnvelopeV1Base64(envelope: string): Uint8Array<ArrayBuffer> | null {
  if (!envelopeEncodedLengths.has(envelope.length) || readCanonicalPaddedBase64DecodedLength(envelope) === null) return null;
  const decoded = decodeBase64(envelope);
  return readEncryptedDataKeyEnvelopeV1Tag(decoded) === null ? null : decoded;
}

type SealInput = Readonly<{
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>;

type SelfMaterial = Readonly<{ purpose: EncryptedDataKeyPurpose; contentRoot: Uint8Array }>;

type OtherContext =
  | Readonly<{ purpose: Exclude<EncryptedDataKeyPurpose, 'transfer-key'>; context?: undefined }>
  | Readonly<{ purpose: 'transfer-key'; context: Uint8Array }>;
type OtherMaterial = OtherContext & Readonly<{ kem: XWingDraft11Kem; digest?: XWingBoxDigest }>;

const emptyContext = new Uint8Array(0);

export function sealEncryptedDataKeyEnvelopeV1(params: SealInput & (
  | Readonly<{ suite?: undefined; recipientPublicKey: Uint8Array }>
  | Readonly<{ suite: 'self' }> & SelfMaterial
  | Readonly<{ suite: 'other'; recipientPublicKey: Uint8Array }> & OtherMaterial
)): Uint8Array<ArrayBuffer> {
  if (params.dataKey.length !== ENCRYPTED_DATA_KEY_V1_BYTES) {
    throw new Error(`Invalid data key length: ${params.dataKey.length}`);
  }
  if (params.suite === 'other') {
    return sealXWingBoxV1({ ...params, plaintext: params.dataKey, context: params.context ?? emptyContext });
  }
  if (params.suite === 'self') {
    const nonce = params.randomBytes(tweetnacl.secretbox.nonceLength);
    const key = deriveDataKeySelfWrappingKeyV1(params.contentRoot, params.purpose);
    try {
      const boxed = tweetnacl.secretbox(params.dataKey, nonce, key);
      const out = new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_SELF_TAG].bytes);
      out[0] = ENCRYPTED_DATA_KEY_SELF_TAG;
      out.set(nonce, 1);
      out.set(boxed, 1 + nonce.length);
      return out;
    } finally {
      key.fill(0);
    }
  }

  const bundle = sealBoxBundle({
    plaintext: params.dataKey,
    recipientPublicKey: params.recipientPublicKey,
    randomBytes: params.randomBytes,
  });
  const out = new Uint8Array(1 + bundle.length);
  out[0] = ENCRYPTED_DATA_KEY_LEGACY_TAG;
  out.set(bundle, 1);
  return out;
}

export function openEncryptedDataKeyEnvelopeV1(params: Readonly<{
  envelope: Uint8Array;
}> & (
  | Readonly<{ recipientSecretKeyOrSeed?: Uint8Array; selfWrappingKey?: Uint8Array }>
  | SelfMaterial
  | Readonly<{ recipient: XWingDraft11Recipient }> & OtherMaterial
)): Uint8Array | null {
  const { envelope } = params;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag === ENCRYPTED_DATA_KEY_OTHER_TAG && 'recipient' in params) {
    return openXWingBoxV1({ ...params, context: params.context ?? emptyContext });
  }
  if (tag === ENCRYPTED_DATA_KEY_SELF_TAG) {
    const derivedKey = 'contentRoot' in params && params.contentRoot.byteLength === ENCRYPTED_DATA_KEY_V1_BYTES
      ? deriveDataKeySelfWrappingKeyV1(params.contentRoot, params.purpose)
      : null;
    const key = 'selfWrappingKey' in params ? params.selfWrappingKey : derivedKey;
    if (key?.byteLength !== ENCRYPTED_DATA_KEY_V1_BYTES) return null;
    try {
      const ciphertextOffset = 1 + tweetnacl.secretbox.nonceLength;
      return tweetnacl.secretbox.open(envelope.subarray(ciphertextOffset), envelope.subarray(1, ciphertextOffset), key);
    } finally {
      derivedKey?.fill(0);
    }
  }
  if (tag !== ENCRYPTED_DATA_KEY_LEGACY_TAG || !('recipientSecretKeyOrSeed' in params) || !params.recipientSecretKeyOrSeed) return null;
  const opened = openBoxBundle({
    bundle: envelope.subarray(1),
    recipientSecretKeyOrSeed: params.recipientSecretKeyOrSeed,
  });
  return opened?.byteLength === ENCRYPTED_DATA_KEY_V1_BYTES ? opened : null;
}
