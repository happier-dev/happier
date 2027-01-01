import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { deriveApiTokenChildStatementKeyV1 } from '../crypto/keyDerivation.js';
import type { EmbedSessionRecipientBindingV2 } from '../embed/embedSessionRecipientBindingV2.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ApiTokenChildStatementStringV1Schema, ApiTokenHomeIdentitySchema, ApiTokenUuidV4Schema, ApiTokenXWingContentPublicKeySchema } from './accountApiTokenCredentialV1.js';
import { isApiTokenGrantWithinV1 } from './apiTokenGrant.js';
import { ApiTokenGrantReadV1Schema, type ApiTokenGrantV1 } from './apiTokenGrantSchemaV1.js';

/**
 * What a limited token or an Embed states about a token it makes, with a keyed hash.
 *
 * The key comes from the maker's secret, which the owner's computers derive again from the Account's content root. They
 * check this and the owner's statement about the maker, so a token made by another token can prove its calls while the
 * Home can't make one up. The token itself doesn't have this key: it can neither check nor change what stands here. Only
 * the owner's own statement can stand above it, so a token made this way can't make a further one.
 */
const DOMAIN = 'happier:api-token-child:v1';

const PayloadSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeId: ApiTokenHomeIdentitySchema,
  accountId: z.string().check(z.minLength(1)),
  parentTokenId: ApiTokenUuidV4Schema,
  tokenId: ApiTokenUuidV4Schema,
  /** Receives the key of each Session this token starts. Without it, as for an Embed, its maker receives them. */
  recipientPublicKey: z.optional(ApiTokenXWingContentPublicKeySchema),
  grant: ApiTokenGrantReadV1Schema,
  expiresAt: z.iso.datetime({ offset: true }),
}));
export type ApiTokenChildStatementV1 = z.infer<typeof PayloadSchema>;

const utf8 = new TextEncoder();
function computeMac(payload: string, makerSecret: Uint8Array): Uint8Array {
  const key = deriveApiTokenChildStatementKeyV1(makerSecret);
  try { return hmac(sha256, key, utf8.encode(`${DOMAIN}\0${payload}`)); } finally { key.fill(0); }
}

export function createApiTokenChildStatementV1(input: Readonly<{ payload: ApiTokenChildStatementV1; makerSecret: Uint8Array }>): string {
  const payload = encodeBase64(utf8.encode(createCanonicalJsonSigningInput(PayloadSchema.parse(input.payload))), 'base64url');
  return `c1.${payload}.${encodeBase64(computeMac(payload, input.makerSecret), 'base64url')}`;
}

/** Which token's owner statement this one needs. It proves nothing by itself. */
export function readUnverifiedApiTokenChildStatementV1(statement: unknown): ApiTokenChildStatementV1 | null {
  const text = ApiTokenChildStatementStringV1Schema.safeParse(statement);
  if (!text.success) return null;
  try {
    const parsed = PayloadSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(text.data.split('.')[1]!, 'base64url'))));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

type ApiTokenChildStatementSubject = Readonly<{
  statement: unknown;
  tokenId: string;
  parent: Pick<EmbedSessionRecipientBindingV2, 'homeId' | 'accountId' | 'tokenId'>;
}>;

/** For the token itself, which can't check its maker's hash: the statement if it is about this token and this maker. */
export function readUnverifiedApiTokenChildStatementAboutV1({ statement, tokenId, parent }: ApiTokenChildStatementSubject): ApiTokenChildStatementV1 | null {
  const stated = readUnverifiedApiTokenChildStatementV1(statement);
  return stated && stated.tokenId === tokenId && stated.parentTokenId === parent.tokenId
    && stated.homeId === parent.homeId && stated.accountId === parent.accountId ? stated : null;
}

/** The statement about exactly this token, made by the token the owner's statement is about, or null. */
export function verifyApiTokenChildStatementV1(input: ApiTokenChildStatementSubject & Readonly<{ makerSecret: Uint8Array }>): ApiTokenChildStatementV1 | null {
  const stated = readUnverifiedApiTokenChildStatementAboutV1(input);
  if (!stated) return null;
  const [, payload, mac] = (input.statement as string).split('.') as [string, string, string];
  return tweetnacl.verify(computeMac(payload, input.makerSecret), decodeBase64(mac, 'base64url')) ? stated : null;
}

/** The rules the Home adds to a token that nobody picked the Actions for: one made by another token, or an Embed. */
export function withApiTokenApprovalSettingsV1(grant: ApiTokenGrantV1): ApiTokenGrantV1 {
  return { ...grant, followsApprovalSettings: true };
}

/** Whether the maker may still give these rules. A Session it started counts when it may work on this computer. */
export function isApiTokenChildGrantWithinOwnersV1(child: ApiTokenGrantV1, owners: ApiTokenGrantV1, machineId: string): boolean {
  const { targets } = owners;
  return isApiTokenGrantWithinV1(child, targets?.machines.includes(machineId)
    ? { ...owners, targets: { ...targets, sessions: [...new Set([...targets.sessions, ...child.targets?.sessions ?? []])] } } : owners);
}
