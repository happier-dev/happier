import { createHash, randomBytes } from 'node:crypto';

import { createFiniteTransferEncryption, FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH } from '../finiteTransferEncryption.js';
import { openAes256GcmBytes, sealAes256GcmBytes } from './aes256GcmBytes.js';
import { TRANSFER_CHUNK_HARD_MAX_BYTES } from './transferChunkSizeLimit.js';

// The direct peer upload route admits one sealed chunk and its finite key envelope.
const TRANSFER_ENCRYPTED_CHUNK_HARD_MAX_BYTES =
  1 + 12 + TRANSFER_CHUNK_HARD_MAX_BYTES + 16;
const TRANSFER_CHUNK_JSON_BODY_OVERHEAD_BYTES = 4 * 1024;

function resolveBase64EncodedCharsUpperBound(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

export function resolveEncryptedTransferChunkJsonBodyMaxBytes(): number {
  return (
    resolveBase64EncodedCharsUpperBound(TRANSFER_ENCRYPTED_CHUNK_HARD_MAX_BYTES)
    + FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH
    + TRANSFER_CHUNK_JSON_BODY_OVERHEAD_BYTES
  );
}

function defaultRandomBytes(length: number): Uint8Array {
  return new Uint8Array(randomBytes(length));
}

const finiteTransferEncryption = createFiniteTransferEncryption({ randomBytes: defaultRandomBytes, openAes256GcmBytes, sealAes256GcmBytes });
// One name per export: the CLI's declaration bundler can't read a destructured one.
export const createFiniteTransferRecipient = finiteTransferEncryption.createFiniteTransferRecipient;
export const startFiniteTransfer = finiteTransferEncryption.startFiniteTransfer;
export const openFiniteTransfer = finiteTransferEncryption.openFiniteTransfer;
export const createFiniteUploadSender = finiteTransferEncryption.createFiniteUploadSender;

export function createTransferManifestHash(payload: Buffer): string {
  return `sha256:${createHash('sha256').update(payload).digest('hex')}`;
}
