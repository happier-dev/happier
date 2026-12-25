import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { signEd25519Message, verifyEd25519Signature } from '../crypto/ed25519.js';
import type { EmbedSessionRecipientBindingV2 } from '../embed/embedSessionRecipientBindingV2.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { accountApiTokenCanonicalBytesSchema, ApiTokenChildStatementStringV1Schema, ApiTokenHomeIdentitySchema, ApiTokenUuidV4Schema, ApiTokenXWingContentPublicKeySchema } from './accountApiTokenCredentialV1.js';
import { isApiTokenGrantWithinV1 } from './apiTokenGrant.js';
import { ApiTokenGrantReadV1Schema, type ApiTokenGrantV1 } from './apiTokenGrantSchemaV1.js';

/**
 * What a limited token or an Embed signs about a token it makes.
 *
 * The owner's statement names the maker's key; the maker signs this with it. A computer checks both, so a token made by
 * another token can prove its calls while the Home can't make one up. Only the owner's own statement can stand above it,
 * so a token made this way can't make a further one.
 */
const DOMAIN = 'happier:api-token-child:v1';

const PayloadSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeId: ApiTokenHomeIdentitySchema,
  accountId: z.string().check(z.minLength(1)),
  parentTokenId: ApiTokenUuidV4Schema,
  tokenId: ApiTokenUuidV4Schema,
  /** Checks the signature on each of this token's calls. */
  proofPublicKey: accountApiTokenCanonicalBytesSchema(32, 'base64url'),
  /** Receives the key of each Session this token starts. Without it, as for an Embed, its maker receives them. */
  recipientPublicKey: z.optional(ApiTokenXWingContentPublicKeySchema),
  grant: ApiTokenGrantReadV1Schema,
  expiresAt: z.iso.datetime({ offset: true }),
}));
export type ApiTokenChildStatementV1 = z.infer<typeof PayloadSchema>;

const utf8 = new TextEncoder();
const signedBytes = (payload: string) => utf8.encode(`${DOMAIN}\0${payload}`);

export function signApiTokenChildStatementV1(input: Readonly<{ payload: ApiTokenChildStatementV1; parentProofSecretKey: Uint8Array }>): string {
  const payload = encodeBase64(utf8.encode(createCanonicalJsonSigningInput(PayloadSchema.parse(input.payload))), 'base64url');
  return `c1.${payload}.${encodeBase64(signEd25519Message(signedBytes(payload), input.parentProofSecretKey), 'base64url')}`;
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

/** The statement about exactly this token, signed by the token the owner's statement is about, or null. */
export function verifyApiTokenChildStatementV1(input: Readonly<{
  statement: unknown;
  tokenId: string;
  parent: Pick<EmbedSessionRecipientBindingV2, 'homeId' | 'accountId' | 'tokenId' | 'proofPublicKey'>;
}>): ApiTokenChildStatementV1 | null {
  const stated = readUnverifiedApiTokenChildStatementV1(input.statement);
  if (!stated || stated.tokenId !== input.tokenId || stated.parentTokenId !== input.parent.tokenId
    || stated.homeId !== input.parent.homeId || stated.accountId !== input.parent.accountId) return null;
  const [, payload, signature] = (input.statement as string).split('.') as [string, string, string];
  return verifyEd25519Signature(signedBytes(payload), decodeBase64(signature, 'base64url'),
    decodeBase64(input.parent.proofPublicKey, 'base64url')) ? stated : null;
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
