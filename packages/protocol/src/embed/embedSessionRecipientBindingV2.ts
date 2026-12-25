import { ApiTokenGrantReadV1Schema, type ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import { withApiTokenApprovalSettingsV1 } from '../auth/apiTokenChildStatementV1.js';
import { accountApiTokenCanonicalBytesSchema, ApiTokenHomeIdentitySchema, ApiTokenUuidV4Schema, ApiTokenXWingContentPublicKeySchema } from '../auth/accountApiTokenCredentialV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { deriveEd25519KeyPair, signEd25519Message, verifyEd25519Signature } from '../crypto/ed25519.js';
import { deriveApiTokenPermissionSigningSeedV1 } from '../crypto/keyDerivation.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MachineInstallationIdentifierSchema, MachineInstallationXWingPublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { z } from '../zodRuntimePolicy.js';
import { EmbedSessionRecipientBindingV2StringSchema } from './embedSessionRecipientBindingV1.js';

/**
 * Version 2 of the owner's binding, for a limited API token or an Embed that starts work.
 *
 * It states everything the owner lets the token do, the token's public keys and the owner's
 * computers. Version 1 is a sealed digest, which only the Account can check. The token's caller
 * needs the computers' keys from here, so this version is readable and signed with a key that
 * only the Account content root yields. A replaced recovery key replaces that key too.
 */
const DOMAIN = 'happier:api-token-permission:v2';

const PayloadSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  homeId: ApiTokenHomeIdentitySchema,
  accountId: z.string().check(z.minLength(1)),
  tokenId: ApiTokenUuidV4Schema,
  /** Receives the key of each Session the token starts or is given. */
  recipientPublicKey: ApiTokenXWingContentPublicKeySchema,
  /** Checks the signature on each of the token's calls. */
  proofPublicKey: accountApiTokenCanonicalBytesSchema(32, 'base64url'),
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

function deriveSigningPair(contentRoot: Uint8Array) {
  const seed = deriveApiTokenPermissionSigningSeedV1(contentRoot);
  try { return deriveEd25519KeyPair(seed); } finally { seed.fill(0); }
}

/** The token's credential keeps this key, so its caller can check a binding without the Account's secret. */
export function deriveApiTokenPermissionPublicKeyV1(contentRoot: Uint8Array): string {
  const pair = deriveSigningPair(contentRoot);
  pair.secretKey.fill(0);
  return encodeBase64(pair.publicKey, 'base64url');
}

/** A token for named computers only reaches those. A named Session can run on any of the owner's computers. */
function statedComputers({ grant, computers }: EmbedSessionRecipientBindingV2): EmbedSessionRecipientBindingV2['computers'] {
  const named = grant.targets && grant.targets.sessions.length === 0 ? grant.targets.machines : [];
  return computers.filter(entry => named.length === 0 || named.includes(entry.machineId))
    .sort((left, right) => left.machineId < right.machineId ? -1 : 1);
}

export function signEmbedSessionRecipientBindingV2(input: Readonly<{
  payload: EmbedSessionRecipientBindingV2;
  contentRoot: Uint8Array;
}>): string {
  const payload = encodeBase64(utf8.encode(createCanonicalJsonSigningInput(PayloadSchema.parse({ ...input.payload, computers: statedComputers(input.payload) }))), 'base64url');
  const pair = deriveSigningPair(input.contentRoot);
  try { return `v2.${payload}.${encodeBase64(signEd25519Message(signedBytes(payload), pair.secretKey), 'base64url')}`; }
  finally { pair.secretKey.fill(0); }
}

/** For Home, which can't check the signature. It only compares the statement with the row it stores. */
export function readUnverifiedEmbedSessionRecipientBindingV2(binding: unknown): EmbedSessionRecipientBindingV2 | null {
  const text = EmbedSessionRecipientBindingV2StringSchema.safeParse(binding);
  if (!text.success) return null;
  try {
    const parsed = PayloadSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(text.data.split('.')[1]!, 'base64url'))));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

/** The owner's statement about exactly this token, or null. */
export function verifyEmbedSessionRecipientBindingV2(input: Readonly<{
  binding: unknown;
  expected: Pick<EmbedSessionRecipientBindingV2, 'homeId' | 'accountId' | 'tokenId'>;
} & ({ contentRoot: Uint8Array } | { permissionPublicKey: string })>): EmbedSessionRecipientBindingV2 | null {
  const text = EmbedSessionRecipientBindingV2StringSchema.safeParse(input.binding);
  if (!text.success) return null;
  const [, payload, signature] = text.data.split('.') as [string, string, string];
  const publicKey = decodeBase64('contentRoot' in input
    ? deriveApiTokenPermissionPublicKeyV1(input.contentRoot) : input.permissionPublicKey, 'base64url');
  if (!verifyEd25519Signature(signedBytes(payload), decodeBase64(signature, 'base64url'), publicKey)) return null;
  const stated = readUnverifiedEmbedSessionRecipientBindingV2(text.data);
  return stated && stated.homeId === input.expected.homeId && stated.accountId === input.expected.accountId
    && stated.tokenId === input.expected.tokenId ? stated : null;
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
 * `editedFrom` must still say what the owner signed.
 */
export function renewEmbedSessionRecipientBindingV2(input: Readonly<{
  binding: unknown;
  expected: Pick<EmbedSessionRecipientBindingV2, 'homeId' | 'accountId' | 'tokenId'>;
  contentRoot: Uint8Array;
  computers: EmbedSessionRecipientBindingV2['computers'];
  grant?: EmbedSessionRecipientBindingV2['grant'];
  editedFrom?: Parameters<typeof isApiTokenStatementCurrentV2>[0];
}>): string | null {
  const stated = verifyEmbedSessionRecipientBindingV2(input);
  if (!stated) return null;
  const embed = isEmbedStatementV2(stated);
  if (embed && input.editedFrom && !isApiTokenStatementCurrentV2(input.editedFrom)) return null;
  const grant = input.grant && (embed ? withApiTokenApprovalSettingsV1(input.grant) : input.grant);
  return signEmbedSessionRecipientBindingV2({ contentRoot: input.contentRoot,
    payload: { ...stated, computers: input.computers, ...(grant ? { grant } : {}) } });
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
