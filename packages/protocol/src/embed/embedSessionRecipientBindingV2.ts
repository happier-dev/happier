import { sha256 } from '@noble/hashes/sha2.js';

import { ApiTokenGrantReadV1Schema, type ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import { withApiTokenApprovalSettingsV1 } from '../auth/apiTokenChildStatementV1.js';
import { ApiTokenHomeIdentitySchema, ApiTokenUuidV4Schema, ApiTokenXWingContentPublicKeySchema } from '../auth/accountApiTokenCredentialV1.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, verifyAccountMlDsa65 } from '../crypto/accountMlDsa65.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { deriveApiTokenPermissionSigningSeedV1 } from '../crypto/keyDerivation.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineInstallationIdentifierSchema, MachineInstallationXWingPublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { z } from '../zodRuntimePolicy.js';
import { EmbedSessionRecipientBindingSchema } from './embedSessionRecipientBindingSchemasV1.js';

/**
 * The owner's signed statement for a limited API token or an Embed.
 *
 * It carries the token's permissions, its reading address, the owner's computers and the public key that checks the
 * signature. The caller compares that key with the hash in its credential, so it can check a statement but not make one.
 * Replacing the Account recovery key also replaces the signing key derived from the Account content root.
 */
const DOMAIN = 'happier:api-token-permission:v2';

const PayloadSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  homeId: ApiTokenHomeIdentitySchema,
  accountId: z.string().check(z.minLength(1)),
  tokenId: ApiTokenUuidV4Schema,
  /** Receives the key of each Session the token starts or is given. */
  recipientPublicKey: ApiTokenXWingContentPublicKeySchema,
  grant: ApiTokenGrantReadV1Schema,
  expiresAt: z.nullable(z.iso.datetime({ offset: true })),
  /** The owner's computers this token's calls can be sealed to. */
  computers: z.array(z.strictObject({
    machineId: MachineInstallationIdentifierSchema,
    installationId: MachineInstallationIdentifierSchema,
    installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
  })),
}));
export type EmbedSessionRecipientBindingV2 = z.infer<typeof PayloadSchema>;

const utf8 = new TextEncoder();
const signedBytes = (payload: string) => utf8.encode(`${DOMAIN}\0${payload}`);

const hashPublicKey = (publicKey: Uint8Array) => encodeBase64(sha256(publicKey), 'base64url');

/** The token's credential keeps this, so its caller can check a binding without the Account's secret. */
export async function deriveApiTokenPermissionKeyHashV1(contentRoot: Uint8Array): Promise<string> {
  const seed = deriveApiTokenPermissionSigningSeedV1(contentRoot);
  try { return hashPublicKey(await deriveAccountMlDsa65PublicKey(seed)); } finally { seed.fill(0); }
}

/** A token for named computers only reaches those. A named Session can run on any of the owner's computers. */
function statedComputers({ grant, computers }: EmbedSessionRecipientBindingV2): EmbedSessionRecipientBindingV2['computers'] {
  const named = grant.targets && grant.targets.sessions.length === 0 ? grant.targets.machines : [];
  return computers.filter(entry => named.length === 0 || named.includes(entry.machineId))
    .sort((left, right) => left.machineId < right.machineId ? -1 : 1);
}

const encodePayload = (payload: EmbedSessionRecipientBindingV2) => encodeBase64(utf8.encode(
  createCanonicalJsonSigningInput(PayloadSchema.parse({ ...payload, computers: statedComputers(payload) }))), 'base64url');

type SigningInput = Readonly<{ contentRoot: Uint8Array; randomBytes: (length: number) => Uint8Array }>;

async function signPayload(payload: string, { contentRoot, randomBytes }: SigningInput): Promise<string> {
  const seed = deriveApiTokenPermissionSigningSeedV1(contentRoot);
  try {
    const publicKey = await deriveAccountMlDsa65PublicKey(seed);
    const signature = await signAccountMlDsa65(signedBytes(payload), seed, randomBytes);
    return `v2.${payload}.${encodeBase64(publicKey, 'base64url')}.${encodeBase64(signature, 'base64url')}`;
  } finally { seed.fill(0); }
}

export async function signEmbedSessionRecipientBindingV2(input: SigningInput & Readonly<{ payload: EmbedSessionRecipientBindingV2 }>): Promise<string> {
  return await signPayload(encodePayload(input.payload), input);
}

/** For Home, which can't check the signature. It only compares the statement with the row it stores. */
export function readUnverifiedEmbedSessionRecipientBindingV2(binding: unknown): EmbedSessionRecipientBindingV2 | null {
  const text = EmbedSessionRecipientBindingSchema.safeParse(binding);
  if (!text.success) return null;
  try {
    const parsed = PayloadSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(text.data.split('.')[1]!, 'base64url'))));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

/** The owner's statement about exactly this token, or null. */
export async function verifyEmbedSessionRecipientBindingV2(input: Readonly<{
  binding: unknown;
  expected: Pick<EmbedSessionRecipientBindingV2, 'homeId' | 'accountId' | 'tokenId'>;
} & ({ contentRoot: Uint8Array } | { permissionKeyHash: string })>): Promise<EmbedSessionRecipientBindingV2 | null> {
  const stated = readUnverifiedEmbedSessionRecipientBindingV2(input.binding);
  if (!stated || stated.homeId !== input.expected.homeId || stated.accountId !== input.expected.accountId
    || stated.tokenId !== input.expected.tokenId) return null;
  const [, payload, key, signature] = (input.binding as string).split('.') as [string, string, string, string];
  const publicKey = decodeBase64(key, 'base64url');
  // The statement brings its own key, which counts only when it is the one its reader already knows.
  if (hashPublicKey(publicKey) !== ('contentRoot' in input
    ? await deriveApiTokenPermissionKeyHashV1(input.contentRoot) : input.permissionKeyHash)) return null;
  return await verifyAccountMlDsa65(signedBytes(payload), decodeBase64(signature, 'base64url'), publicKey) ? stated : null;
}

/** An Embed's statement repeats the mark Home adds to each of its calls; the person never chose it. */
export const isEmbedStatementV2 = ({ grant }: Pick<EmbedSessionRecipientBindingV2, 'grant'>): boolean => grant.followsApprovalSettings === true;

/** The rules as the person chose them. */
export function readChosenApiTokenGrantV2({ grant }: Pick<EmbedSessionRecipientBindingV2, 'grant'>): EmbedSessionRecipientBindingV2['grant'] {
  const { followsApprovalSettings: _mark, ...chosen } = grant;
  return chosen;
}

/**
 * The owner's statement after a change to the rules or to the owner's computers. It continues from the current one;
 * without that the token keeps none and a new token is needed. An Embed is edited from the row Home shows, so there
 * `editedFrom` must still say what the owner signed. When nothing changed it returns the current one.
 */
export async function renewEmbedSessionRecipientBindingV2(input: SigningInput & Readonly<{
  binding: unknown;
  expected: Pick<EmbedSessionRecipientBindingV2, 'homeId' | 'accountId' | 'tokenId'>;
  computers: EmbedSessionRecipientBindingV2['computers'];
  grant?: EmbedSessionRecipientBindingV2['grant'];
  editedFrom?: Parameters<typeof isApiTokenStatementCurrentV2>[0];
}>): Promise<string | null> {
  const stated = await verifyEmbedSessionRecipientBindingV2(input);
  if (!stated) return null;
  const embed = isEmbedStatementV2(stated);
  if (embed && input.editedFrom && !isApiTokenStatementCurrentV2(input.editedFrom)) return null;
  const grant = input.grant && (embed ? withApiTokenApprovalSettingsV1(input.grant) : input.grant);
  const payload = encodePayload({ ...stated, computers: input.computers, ...(grant ? { grant } : {}) });
  const current = input.binding as string;
  return payload === current.split('.')[1] ? current : await signPayload(payload, input);
}

/** The computer decides with the owner's rules, so Home's must be the same ones. */
export function isSameApiTokenGrantV1(left: unknown, right: unknown): boolean {
  return createCanonicalJsonSigningInput(left) === createCanonicalJsonSigningInput(right);
}

/** Whether a statement says the rules Home applies. Another one makes every call fail until its owner renews it. */
export function isApiTokenStatementCurrentV2(token: Readonly<{ grant: ApiTokenGrantV1; embedConfig?: unknown;
  embedSessionRecipient?: Readonly<{ binding?: string }> }>): boolean {
  const stated = readUnverifiedEmbedSessionRecipientBindingV2(token.embedSessionRecipient?.binding);
  return stated === null || isSameApiTokenGrantV1(stated.grant, token.embedConfig ? withApiTokenApprovalSettingsV1(token.grant) : token.grant);
}
