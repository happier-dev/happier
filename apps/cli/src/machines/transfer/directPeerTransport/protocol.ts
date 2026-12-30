import { z } from 'zod/mini';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { createHash } from 'node:crypto';

import { normalizeDirectPeerTransferEndpointBaseUrl } from '@happier-dev/protocol/machines/transfer/directPeerUrls';
import type { TransferEndpointCandidate } from '@happier-dev/protocol';
import { FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH } from '@happier-dev/transfers';
import { TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE } from '@happier-dev/transfers/node';

export const DirectTransferImportFinalizeRecoveryFailureResponseSchema = lazyZodSchema(() => z.strictObject({
    success: z.literal(false),
    error: z.string(),
    errorCode: z.literal(TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE),
    keepSession: z.literal(true),
  }));

export const DirectPeerTransferResponseSchema = lazyZodSchema(() => z.strictObject({
    transferId: z.string().check(z.minLength(1)),
    manifestHash: z.string().check(z.minLength(1)),
    totalChunks: z.number().check(z.int(), z.positive()),
    sizeBytes: z.optional(z.number().check(z.int(), z.nonnegative())),
    encryptedDataKeyEnvelopeBase64: z.optional(z.string().check(z.length(FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH))),
    name: z.optional(z.string().check(z.minLength(1))),
  }));

export const DirectPeerTransferFailureSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false), error: z.string(), errorCode: z.optional(z.string()),
}));

export const DIRECT_PEER_AUTH_SCHEME = 'Bearer';
export const DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER = 'x-happier-transfer-recipient-public-key';
export const DIRECT_PEER_AUTH_TOKEN_HARD_MAX_CHARS = 256;
export const DIRECT_PEER_RECIPIENT_PUBLIC_KEY_BASE64_HARD_MAX_CHARS = 128;

const DIRECT_PEER_TRANSFER_ID_HARD_MAX_CHARS = 512;
const BASE64URL_KEY_REGEX = /^[A-Za-z0-9_-]+$/;

export function encodeDirectPeerTransferPathKey(transferId: string): string {
  return Buffer.from(transferId, 'utf8').toString('base64url');
}

export function decodeDirectPeerTransferPathKey(transferKey: string): string | null {
  const normalizedTransferKey = transferKey.trim();
  if (normalizedTransferKey.length === 0) {
    return null;
  }

  if (!BASE64URL_KEY_REGEX.test(normalizedTransferKey)) {
    return null;
  }

  try {
    const decoded = Buffer.from(normalizedTransferKey, 'base64url').toString('utf8');
    if (decoded.length === 0 || decoded.length > DIRECT_PEER_TRANSFER_ID_HARD_MAX_CHARS) {
      return null;
    }
    return encodeDirectPeerTransferPathKey(decoded) === normalizedTransferKey
      ? decoded
      : null;
  } catch {
    return null;
  }
}

export function hashTransferToken(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export function formatCandidateHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function readDirectPeerAuthorizationToken(value: string | undefined): string | null {
  const raw = String(value ?? '').trim();
  const match = /^Bearer ([^\s]+)$/.exec(raw);
  return match?.[1] ?? null;
}

export function extractDirectPeerRequestAuth(candidate: TransferEndpointCandidate): Readonly<{
  requestUrl: string;
  authorizationHeader?: string;
}> {
  const explicitAuthorizationToken = typeof candidate.authorizationToken === 'string'
    ? candidate.authorizationToken.trim()
    : '';
  try {
    const requestUrl = normalizeDirectPeerTransferEndpointBaseUrl(candidate.url);
    if (!explicitAuthorizationToken) {
      return { requestUrl };
    }
    return {
      requestUrl,
      authorizationHeader: `${DIRECT_PEER_AUTH_SCHEME} ${explicitAuthorizationToken}`,
    };
  } catch {
    throw new Error('Invalid direct peer endpoint candidate');
  }
}
