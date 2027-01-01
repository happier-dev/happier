import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeBase64, encodeBase64, type Base64Variant } from '../crypto/base64.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { SERVER_IDENTITY_ID_PATTERN } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { ACCOUNT_API_TOKEN_BEARER_V1_SOURCE, ACCOUNT_API_TOKEN_CREDENTIAL_V1_PREFIX, ACCOUNT_API_TOKEN_ID_V1_SOURCE } from './accountApiTokenFormatV1.js';

export const API_TOKEN_ENCRYPTED_CONTENT_REFUSAL = 'This API token can’t read encrypted content, so open it in the signed-in Happier app.';
export const API_TOKEN_PRESENT_USER_REFUSAL = 'This API token can’t complete this request, so use the signed-in Happier app.';
export const API_TOKEN_NEW_TOKEN_REQUIRED_REFUSAL = 'This API token can’t work with an encrypted Account. Create a new token in Happier.';
export const API_TOKEN_RULES_CHANGED_REFUSAL = 'What this API token may do has changed. Open the token in Happier and save it again.';
export const API_TOKEN_MAKER_RULES_CHANGED_REFUSAL = 'This API token was made by another one, and what that one may do has changed. Make a new token with it.';
export const API_TOKEN_COMPUTER_NOT_INCLUDED_REFUSAL = 'This API token doesn’t include that computer. Open the token in Happier and save it again.';
export const API_TOKEN_SESSION_NOT_INCLUDED_REFUSAL = 'This API token can open only the sessions it started or that were chosen for it. To add this one, open the token in Happier and choose Edit access.';

/** `true` needs the content and refuses without it. `own-account` uses it when present and still answers without it. */
export type RequesterAccountContentDemand = boolean | 'own-account';

/** Token content access goes only to a recipient in the token's own Account, whatever the Action demands. */
export function allowsApiTokenContentDelegation(demand: RequesterAccountContentDemand, ownAccountRecipient: boolean): boolean {
  return demand !== false && ownAccountRecipient;
}

export const ApiTokenUuidV4Schema = lazyZodSchema(() => z.string().check(z.regex(new RegExp(`^${ACCOUNT_API_TOKEN_ID_V1_SOURCE}$`, 'u'))));

const ACCOUNT_API_TOKEN_BEARER_V1_PATTERN = new RegExp(`^${ACCOUNT_API_TOKEN_BEARER_V1_SOURCE}$`, 'u');
export const AccountApiTokenBearerV1Schema = lazyZodSchema(() => z.string().check(z.regex(ACCOUNT_API_TOKEN_BEARER_V1_PATTERN)));

export type ParsedAccountApiTokenBearerV1 = Readonly<{
  tokenId: string;
  secret: string;
}>;

/** The sole parser for the exact bearer shape minted by the Account server. */
export function parseAccountApiTokenBearerV1(
  token: string,
): ParsedAccountApiTokenBearerV1 | null {
  const match = ACCOUNT_API_TOKEN_BEARER_V1_PATTERN.exec(token);
  const tokenId = match?.[1];
  const secret = match?.[2];
  return tokenId && secret ? { tokenId, secret } : null;
}

export function accountApiTokenCanonicalBytesSchema(length: number, variant: Base64Variant) {
  const encodedLength = variant === 'base64' ? Math.ceil(length / 3) * 4 : Math.ceil(length * 4 / 3);
  return z.string().check(z.length(encodedLength), z.refine((value) => {
    const bytes = decodeBase64(value, variant);
    return bytes.length === length && encodeBase64(bytes, variant) === value;
  }));
}

export const ApiTokenHomeIdentitySchema = lazyZodSchema(() => z.string().check(z.regex(SERVER_IDENTITY_ID_PATTERN)));
export const ApiTokenContentPublicKeySchema = accountApiTokenCanonicalBytesSchema(32, 'base64');
export const ApiTokenXWingContentPublicKeySchema = accountApiTokenCanonicalBytesSchema(XWING_DRAFT11_PUBLIC_KEY_BYTES, 'base64url');
/** What a maker stated about a token it made (`apiTokenChildStatementV1.ts`). */
export const ApiTokenChildStatementStringV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^c1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u)));
const credentialFields = () => ({
  bearer: AccountApiTokenBearerV1Schema.check(z.refine((value) => {
    const parsed = parseAccountApiTokenBearerV1(value);
    return parsed !== null && accountApiTokenCanonicalBytesSchema(32, 'base64url').safeParse(parsed.secret).success;
  })),
  wrappingSecret: accountApiTokenCanonicalBytesSchema(32, 'base64url'),
  serverIdentityId: ApiTokenHomeIdentitySchema,
  accountId: z.string().check(z.minLength(1)),
});
export const EncryptedAccountApiTokenCredentialV1Schema = lazyZodSchema(() => z.strictObject({
  ...credentialFields(),
  contentPublicKey: ApiTokenContentPublicKeySchema,
  accountXWingPublicKey: z.optional(ApiTokenXWingContentPublicKeySchema),
  /** Only a limited token has it: SHA-256 of the public key that checks what the owner signed about this token. */
  permissionKeyHash: z.optional(accountApiTokenCanonicalBytesSchema(32, 'base64url')),
  /** Only a token made by a limited token has it: what its maker stated about it. */
  childStatement: z.optional(ApiTokenChildStatementStringV1Schema),
}));
export const AccountApiTokenCredentialV1Schema = lazyZodSchema(() => z.union([
  EncryptedAccountApiTokenCredentialV1Schema,
  z.strictObject({
    ...credentialFields(),
    contentPublicKey: z.optional(z.never()),
    accountXWingPublicKey: z.optional(z.never()),
    permissionKeyHash: z.optional(z.never()),
    childStatement: z.optional(z.never()),
  }),
]));
export type AccountApiTokenCredentialV1 = z.infer<typeof AccountApiTokenCredentialV1Schema>;

/** Invocation-local encoding. It must never be used as an HTTP bearer. */
export function formatAccountApiTokenCredentialV1(value: AccountApiTokenCredentialV1): string {
  const payload = AccountApiTokenCredentialV1Schema.parse(value);
  return `${ACCOUNT_API_TOKEN_CREDENTIAL_V1_PREFIX}${encodeBase64(new TextEncoder().encode(JSON.stringify(payload)), 'base64url')}`;
}

export function parseAccountApiTokenCredentialV1(value: string): AccountApiTokenCredentialV1 | null {
  if (!value.startsWith(ACCOUNT_API_TOKEN_CREDENTIAL_V1_PREFIX)) return null;
  try {
    const encoded = value.slice(ACCOUNT_API_TOKEN_CREDENTIAL_V1_PREFIX.length);
    const bytes = decodeBase64(encoded, 'base64url');
    if (encodeBase64(bytes, 'base64url') !== encoded) return null;
    const parsed = AccountApiTokenCredentialV1Schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
