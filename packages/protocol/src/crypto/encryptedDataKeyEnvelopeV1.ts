import tweetnacl from 'tweetnacl';

import { decodeBase64 } from './base64.js';
import { openBoxBundle, sealBoxBundle, type BoxBundleKeyAgreement } from './boxBundle.js';
import { openXWingBoxV1, sealXWingBoxV1, type XWingBoxDigest, type XWingDraft11Kem, type XWingDraft11Recipient } from './xWingBoxV1.js';
import {
  ENCRYPTED_DATA_KEY_ENVELOPE_SUITES,
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES,
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_VERSION_BYTE,
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  ENCRYPTED_DATA_KEY_SELF_TAG,
  ENCRYPTED_DATA_KEY_V1_BYTES,
  readEncryptedDataKeyEnvelopeV1Base64Tag,
  readEncryptedDataKeyEnvelopeV1Tag,
  type EncryptedDataKeyEnvelopeTag,
} from './encryptedDataKeyEnvelopeFormatV1.js';
import {
  deriveDataKeySelfWrappingKeyV1,
  isEncryptedDataKeyPurpose,
  type DataKeySelfBindingV1, type EncryptedDataKeyPurpose, type ResourceDataKeyPurpose,
} from './keyDerivation.js';

export {
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES,
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_VERSION_BYTE,
  ENCRYPTED_DATA_KEY_V1_BYTES,
  readEncryptedDataKeyEnvelopeV1Tag,
};
export type { EncryptedDataKeyEnvelopeTag };

export type EncryptedDataKeyEnvelopeV1 = Readonly<{
  tag: EncryptedDataKeyEnvelopeTag;
  encryptedDataKey: Uint8Array<ArrayBuffer>;
}>;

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

/** Bounds canonical padded inputs before allocating envelope bytes. */
export function decodeEncryptedDataKeyEnvelopeV1Base64(envelope: string): Uint8Array<ArrayBuffer> | null {
  return readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) === null ? null : decodeBase64(envelope);
}

type SealInput = Readonly<{
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>;

type SelfMaterial = DataKeySelfBindingV1 & Readonly<{ contentRoot: Uint8Array }>;

/**
 * Account recipients carry no context. A transfer key is always bound to its
 * transfer, and a request key to its request; Session and Machine keys sealed to a Machine installation are bound
 * to it by `machineInstallationDataKeyContextV1`.
 */
type OtherContext =
  | Readonly<{ purpose: Exclude<EncryptedDataKeyPurpose, 'transfer-key' | 'external-action-request' | 'session' | 'machine'>; context?: undefined }>
  | Readonly<{ purpose: 'session' | 'machine'; context?: Uint8Array }>
  | Readonly<{ purpose: 'transfer-key' | 'external-action-request'; context: Uint8Array }>;
type OtherMaterial<Kem = XWingDraft11Kem> = OtherContext & Readonly<{ kem: Kem; digest?: XWingBoxDigest }>;

const emptyContext = new Uint8Array(0);

/** Seal an own-resource key using the custody already admitted by its writer. */
export function sealOwnResourceDataKeyEnvelopeV1(params: SealInput & DataKeySelfBindingV1<ResourceDataKeyPurpose> & (
  | Readonly<{ contentRoot: Uint8Array; predecessorPublicKey?: never }>
  | Readonly<{ predecessorPublicKey: Uint8Array; contentRoot?: never }>
)): Uint8Array<ArrayBuffer> {
  const { purpose, dataKey, randomBytes } = params;
  if (params.contentRoot !== undefined) {
    return sealEncryptedDataKeyEnvelopeV1({ ...params, suite: 'self', contentRoot: params.contentRoot });
  }
  return sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose, dataKey, randomBytes, recipientPublicKey: params.predecessorPublicKey });
}

export function sealEncryptedDataKeyEnvelopeV1(params: SealInput & (
  | Readonly<{ suite: 'legacy'; purpose: EncryptedDataKeyPurpose; recipientPublicKey: Uint8Array }>
  | Readonly<{ suite: 'self' }> & SelfMaterial
  | Readonly<{ suite: 'other'; recipientPublicKey: Uint8Array }> & OtherMaterial
)): Uint8Array<ArrayBuffer> {
  if (!isEncryptedDataKeyPurpose(params.purpose)) throw new TypeError('An envelope purpose is required');
  if (params.dataKey.length !== ENCRYPTED_DATA_KEY_V1_BYTES) {
    throw new Error(`Invalid data key length: ${params.dataKey.length}`);
  }
  if (params.suite === 'other') {
    return sealXWingBoxV1({ ...params, plaintext: params.dataKey, context: params.context ?? emptyContext });
  }
  if (params.suite === 'self') {
    const nonce = params.randomBytes(tweetnacl.secretbox.nonceLength);
    const key = deriveDataKeySelfWrappingKeyV1(params.contentRoot, params);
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

  if (params.suite !== 'legacy') throw new TypeError('An envelope suite is required');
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
  | Readonly<{ recipient: XWingDraft11Recipient }> & OtherMaterial<Pick<XWingDraft11Kem, 'decapsulate'>>
), legacyKeyAgreement?: BoxBundleKeyAgreement): Uint8Array | null {
  const { envelope } = params;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag === ENCRYPTED_DATA_KEY_OTHER_TAG && 'recipient' in params) {
    return openXWingBoxV1({ ...params, context: params.context ?? emptyContext });
  }
  if (tag === ENCRYPTED_DATA_KEY_SELF_TAG) {
    const derivedKey = 'contentRoot' in params && params.contentRoot.byteLength === ENCRYPTED_DATA_KEY_V1_BYTES
      ? deriveDataKeySelfWrappingKeyV1(params.contentRoot, params)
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
  }, legacyKeyAgreement);
  return opened?.byteLength === ENCRYPTED_DATA_KEY_V1_BYTES ? opened : null;
}
