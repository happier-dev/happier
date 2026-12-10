import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import {
  decodeEncryptedDataKeyEnvelopeV1Base64,
  readEncryptedDataKeyEnvelopeV1Tag,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import {
  ENCRYPTED_DATA_KEY_ENVELOPE_SUITES,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  ENCRYPTED_DATA_KEY_V1_BYTES,
  XWING_DRAFT11_PUBLIC_KEY_BYTES,
  XWING_DRAFT11_SEED_BYTES,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { openXWingBoxV1WithPortableKem, type XWingBoxOpenInput, type XWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingBoxV1';

import { TRANSFER_CHUNK_HARD_MAX_BYTES } from './node/transferChunkSizeLimit.js';

const CHUNK_TAG = 1;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const CHUNK_HEADER_BYTES = 1 + NONCE_BYTES;
const CHUNK_OVERHEAD_BYTES = CHUNK_HEADER_BYTES + AUTH_TAG_BYTES;
const MAX_WIRE_CHUNK_BYTES = TRANSFER_CHUNK_HARD_MAX_BYTES + CHUNK_OVERHEAD_BYTES;
export const FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH = Math.ceil(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_OTHER_TAG].bytes / 3) * 4;
export const FINITE_TRANSFER_RECIPIENT_PUBLIC_KEY_BASE64_LENGTH = Math.ceil(XWING_DRAFT11_PUBLIC_KEY_BYTES / 3) * 4;
const textEncoder = new TextEncoder();

export type FiniteTransferContextV1 = Readonly<{
  homeId: string;
  accountId: string;
  transferId: string;
  grantId: string;
  direction: 'upload' | 'download';
}>;

export type FiniteCarrierAdmission = Readonly<Pick<FiniteTransferContextV1, 'homeId' | 'accountId' | 'grantId'>>;

export type FiniteTransferManifestV1 = Readonly<{
  transferId: string;
  totalChunks: number;
  sizeBytes: number;
  manifestHash?: string;
}>;

export type EncryptedFiniteTransferManifestV1 = FiniteTransferManifestV1 & Readonly<{
  encryptedDataKeyEnvelopeBase64: string;
}>;

type RandomBytes = (length: number) => Uint8Array;
type AesGcmMaterial = Readonly<{ key: Uint8Array; nonce: Uint8Array; aad: Uint8Array }>;
type AesGcmResult = Uint8Array | Promise<Uint8Array>;
export type FiniteTransferRecipient = Readonly<{
  recipientPublicKeyBase64: string;
  keyPair: XWingDraft11Recipient;
}>;

function requireCanonicalBase64Length(value: string, minimum: number, maximum = minimum): void {
  if (value.length > Math.ceil(maximum / 3) * 4) throw new Error('Invalid finite transfer encoding');
  const length = readCanonicalPaddedBase64DecodedLength(value);
  if (length === null || length < minimum || length > maximum) throw new Error('Invalid finite transfer encoding');
}

export function isFiniteTransferRecipientPublicKeyBase64(value: string): boolean {
  return value.length === FINITE_TRANSFER_RECIPIENT_PUBLIC_KEY_BASE64_LENGTH
    && readCanonicalPaddedBase64DecodedLength(value) === XWING_DRAFT11_PUBLIC_KEY_BYTES;
}

function captureAdmission(context: FiniteTransferContextV1, manifest: FiniteTransferManifestV1) {
  const { homeId, accountId, transferId, grantId, direction } = context;
  if (![homeId, accountId, transferId, grantId].every(value => typeof value === 'string' && value.length > 0)
    || (direction !== 'upload' && direction !== 'download') || transferId !== manifest.transferId
    || !Number.isSafeInteger(manifest.totalChunks) || manifest.totalChunks < 1
    || !Number.isSafeInteger(manifest.sizeBytes) || manifest.sizeBytes < 0
    || (direction === 'download' || manifest.manifestHash !== undefined)
      && (typeof manifest.manifestHash !== 'string' || manifest.manifestHash.length === 0)) {
    throw new Error('Invalid finite transfer admission');
  }
  const { manifestHash, totalChunks, sizeBytes } = manifest;
  const facts = { homeId, accountId, transferId, grantId, direction };
  // Validate and serialize the admission context once through canonical JSON; then precompute the
  // constant lexicographically ordered chunk AAD segments so chunkAad() does zero per-chunk sorting/JSON work.
  const contextBytes = textEncoder.encode(createCanonicalJsonSigningInput(facts));
  const aadPrefix = `{"accountId":${JSON.stringify(accountId)},"direction":${JSON.stringify(direction)},"final":`;
  const aadMiddle = `,"grantId":${JSON.stringify(grantId)},"homeId":${JSON.stringify(homeId)},"sequence":`;
  const aadSuffix = `,"transferId":${JSON.stringify(transferId)},"v":${CHUNK_TAG}}`;
  const aadNonFinalPrefix = `${aadPrefix}false${aadMiddle}`;
  const aadFinalPrefix = `${aadPrefix}true${aadMiddle}`;
  const finalSequence = totalChunks - 1;
  return {
    manifest: { transferId, manifestHash, totalChunks, sizeBytes },
    context: contextBytes,
    chunkAad(sequence: number): Uint8Array {
      if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence >= totalChunks) {
        throw new Error('Invalid finite transfer chunk index');
      }
      return textEncoder.encode(`${sequence === finalSequence ? aadFinalPrefix : aadNonFinalPrefix}${sequence}${aadSuffix}`);
    },
  };
}

/** The carrier supplies independently admitted context and owns the manifest lifetime. */
export function createFiniteTransferEncryption(runtime: Readonly<{
  randomBytes: RandomBytes;
  openXWingBox?(input: XWingBoxOpenInput, signal?: AbortSignal): Promise<Uint8Array | null>;
  sealAes256GcmBytes(params: AesGcmMaterial & Readonly<{ plaintext: Uint8Array }>): AesGcmResult;
  openAes256GcmBytes(params: AesGcmMaterial & Readonly<{ ciphertext: Uint8Array }>): AesGcmResult;
}>) {
  const encryption = {
    async createFiniteTransferRecipient(params?: Readonly<{ randomBytes?: RandomBytes }>): Promise<FiniteTransferRecipient> {
      const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
      const seed = (params?.randomBytes ?? runtime.randomBytes)(XWING_DRAFT11_SEED_BYTES);
      try {
        const keyPair = await createXWingDraft11Recipient(seed);
        return { recipientPublicKeyBase64: encodeBase64(keyPair.publicKey), keyPair };
      } finally {
        seed.fill(0);
      }
    },

    async startFiniteTransfer(input: Readonly<{
      context: FiniteTransferContextV1;
      manifest: FiniteTransferManifestV1;
      recipientPublicKeyBase64: string;
      randomBytes?: RandomBytes;
    }>) {
      const admission = captureAdmission(input.context, input.manifest);
      const randomBytes = input.randomBytes ?? runtime.randomBytes;
      if (!isFiniteTransferRecipientPublicKeyBase64(input.recipientPublicKeyBase64)) {
        throw new Error('Invalid finite transfer recipient');
      }
      const recipientPublicKey = decodeBase64(input.recipientPublicKeyBase64);
      const { loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
      const kem = await loadXWingDraft11();
      const key = randomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
      const envelope = sealEncryptedDataKeyEnvelopeV1({
        suite: 'other', purpose: 'transfer-key', dataKey: key, context: admission.context, recipientPublicKey, kem, randomBytes,
      });
      return {
        manifest: Object.freeze({ ...admission.manifest, encryptedDataKeyEnvelopeBase64: encodeBase64(envelope) }),
        async sealChunk(sequence: number, plaintext: Uint8Array): Promise<string> {
          if (plaintext.length > TRANSFER_CHUNK_HARD_MAX_BYTES) throw new Error('Invalid finite transfer chunk length');
          const aad = admission.chunkAad(sequence);
          const nonce = randomBytes(NONCE_BYTES);
          const ciphertext = await runtime.sealAes256GcmBytes({ key, nonce, aad, plaintext });
          const chunk = new Uint8Array(CHUNK_HEADER_BYTES + ciphertext.length);
          chunk[0] = CHUNK_TAG;
          chunk.set(nonce, 1);
          chunk.set(ciphertext, CHUNK_HEADER_BYTES);
          return encodeBase64(chunk);
        },
      };
    },

    async openFiniteTransfer(input: Readonly<{
      context: FiniteTransferContextV1;
      manifest: EncryptedFiniteTransferManifestV1;
      recipient: FiniteTransferRecipient;
      signal?: AbortSignal;
    }>) {
      const admission = captureAdmission(input.context, input.manifest);
      const encryptedDataKeyEnvelopeBase64 = input.manifest.encryptedDataKeyEnvelopeBase64;
      const envelope = encryptedDataKeyEnvelopeBase64.length === FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH
        ? decodeEncryptedDataKeyEnvelopeV1Base64(encryptedDataKeyEnvelopeBase64) : null;
      if (!envelope || readEncryptedDataKeyEnvelopeV1Tag(envelope) !== ENCRYPTED_DATA_KEY_OTHER_TAG) {
        throw new Error('Finite transfer key unavailable');
      }
      const openBox = runtime.openXWingBox ?? openXWingBoxV1WithPortableKem;
      const key = await openBox({
        envelope, recipient: input.recipient.keyPair, purpose: 'transfer-key', context: admission.context,
      }, input.signal);
      if (key?.length !== ENCRYPTED_DATA_KEY_V1_BYTES) throw new Error('Finite transfer key unavailable');
      const manifest = Object.freeze({ ...admission.manifest, encryptedDataKeyEnvelopeBase64 });

      return {
        /** Resume reuses the already-open context and key only for the exact start record. */
        matchesManifest(candidate: EncryptedFiniteTransferManifestV1): boolean {
          return candidate.transferId === manifest.transferId && candidate.manifestHash === manifest.manifestHash
            && candidate.totalChunks === manifest.totalChunks && candidate.sizeBytes === manifest.sizeBytes
            && candidate.encryptedDataKeyEnvelopeBase64 === manifest.encryptedDataKeyEnvelopeBase64;
        },
        async openChunk(sequence: number, payloadBase64: string): Promise<Uint8Array> {
          const aad = admission.chunkAad(sequence);
          requireCanonicalBase64Length(payloadBase64, CHUNK_OVERHEAD_BYTES, MAX_WIRE_CHUNK_BYTES);
          const chunk = decodeBase64(payloadBase64);
          if (chunk[0] !== CHUNK_TAG) throw new Error('Invalid finite transfer chunk format');
          const nonce = chunk.subarray(1, CHUNK_HEADER_BYTES);
          const ciphertext = chunk.subarray(CHUNK_HEADER_BYTES);
          return await runtime.openAes256GcmBytes({ key, nonce, aad, ciphertext });
        },
      };
    },
  };
  return {
    ...encryption,
    createFiniteUploadSender(prepared: Readonly<{
      uploadId: string;
      expectedSizeBytes: number;
      chunkSizeBytes: number;
      recipientPublicKeyBase64: string;
    }>, admission: FiniteCarrierAdmission) {
      let start: ReturnType<typeof encryption.startFiniteTransfer> | undefined;
      const readStart = () => {
        start ??= encryption.startFiniteTransfer({
          context: { ...admission, transferId: prepared.uploadId, direction: 'upload' },
          manifest: { transferId: prepared.uploadId, sizeBytes: prepared.expectedSizeBytes,
            totalChunks: Math.max(1, Math.ceil(prepared.expectedSizeBytes / prepared.chunkSizeBytes)) },
          recipientPublicKeyBase64: prepared.recipientPublicKeyBase64,
        });
        return start;
      };
      return {
        async prepareChunk(index: number, bytes: Uint8Array) {
          const sender = await readStart();
          const payloadBase64 = await sender.sealChunk(index, bytes);
          return { payloadBase64, ...(index === 0 ? { encryptedDataKeyEnvelopeBase64: sender.manifest.encryptedDataKeyEnvelopeBase64 } : {}) };
        },
        async prepareFinalize() {
          if (prepared.expectedSizeBytes !== 0) return undefined;
          const { manifest } = await readStart();
          return { encryptedDataKeyEnvelopeBase64: manifest.encryptedDataKeyEnvelopeBase64 };
        },
      };
    },
  };
}
