import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../crypto/accountMlDsa65.js';
import { ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1 } from '../crypto/accountContentKeyBindingFormatV1.js';
import { encodeBase64, readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { normalizeServerIdentityIdCapability, SERVER_IDENTITY_ID_PATTERN } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { TeamInvitationAccountAdmissionV1Schema } from './accountAdmission.js';
import { HostedTermsAcceptanceSchema } from './hostedTermsAcceptance.js';

const ExpectedAccountIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const ChallengeIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(128)));
const ChallengeNonceSchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(256)));
const ChallengeInstantSchema = lazyZodSchema(() => z.string().check(z.iso.datetime({ offset: true })));

export const KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH = 4 * Math.ceil(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES / 3);
export const KeyChallengeProofSuiteSchema = lazyZodSchema(() => z.enum(['ed25519', 'ml-dsa-65']));
export type KeyChallengeProofSuite = z.infer<typeof KeyChallengeProofSuiteSchema>;

export function canonicalizeKeyChallengeV2AudienceOrigin(
  value: unknown,
): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

const KeyChallengeV2AudienceOriginSchema = lazyZodSchema(() => z
  .string().check(z.trim(), z.minLength(1), z.maxLength(191), z.refine((value) => canonicalizeKeyChallengeV2AudienceOrigin(value) === value, 'origin must be a canonical HTTP(S) origin')));

const KeyChallengeV2ServerIdentityIdSchema = lazyZodSchema(() => z.optional(z.codec(
  z.string(),
  z.string().check(z.regex(SERVER_IDENTITY_ID_PATTERN)),
  {
    decode: (value) => normalizeServerIdentityIdCapability(value) ?? value,
    encode: (value) => value,
  },
)));

export const KeyChallengeV2AudienceSchema = lazyZodSchema(() => z.strictObject({
    origin: KeyChallengeV2AudienceOriginSchema,
    serverIdentityId: KeyChallengeV2ServerIdentityIdSchema,
  }));
export type KeyChallengeV2Audience = z.infer<
  typeof KeyChallengeV2AudienceSchema
>;

const KeyChallengeContinuationKindV1Schema = lazyZodSchema(() => z.enum([
  'external_oauth_finalize', 'native_email_provision', 'account_encryption_migration', 'account_recovery_rotation',
  'mtls_account_enrollment',
]));
export const KeyChallengeContinuationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: KeyChallengeContinuationKindV1Schema,
  digest: z.string().check(z.length(43), z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)),
}));
export type KeyChallengeContinuationV1 = z.infer<typeof KeyChallengeContinuationV1Schema>;

/** The pending certificate claim supplies the subject and the challenge supplies the Home audience. */
export function createMtlsAccountEnrollmentContinuationV1(pending: string): KeyChallengeContinuationV1 {
  return {
    kind: 'mtls_account_enrollment',
    digest: computeCanonicalDomainSeparatedDigest('happier:mtls-account-enrollment:v1', [
      createCanonicalJsonSigningInput({ pending: pending.trim() }),
    ]),
  };
}

export const KeyChallengeV2IssueRequestSchema = lazyZodSchema(() => z.strictObject({
    expectedAccountId: z.optional(ExpectedAccountIdSchema),
    continuation: z.optional(KeyChallengeContinuationV1Schema),
  }));
export type KeyChallengeV2IssueRequest = z.infer<
  typeof KeyChallengeV2IssueRequestSchema
>;

export const KeyChallengeV2IssueResponseSchema = lazyZodSchema(() => z.strictObject({
    challengeId: ChallengeIdSchema,
    nonce: ChallengeNonceSchema,
    issuedAt: ChallengeInstantSchema,
    expiresAt: ChallengeInstantSchema,
    audience: KeyChallengeV2AudienceSchema,
  }));
export type KeyChallengeV2IssueResponse = z.infer<
  typeof KeyChallengeV2IssueResponseSchema
>;

const KeyChallengeV2SigningFactsSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(KeyChallengeV2IssueResponseSchema, {
  expectedAccountId: z.optional(ExpectedAccountIdSchema),
  requireExistingAccount: z.optional(z.literal(true)),
})));

type KeyChallengeV2SigningFacts = KeyChallengeV2IssueResponse & {
  expectedAccountId?: string;
  requireExistingAccount?: true;
};

/** Bind the admitted route and credential kind to the issued challenge and stable Account locator. */
export function createKeyChallengeProofSigningInputV3(params: Readonly<{
  proofSuite: KeyChallengeProofSuite;
  purpose: string;
  credentialKind: string;
  locator: Uint8Array;
  challenge: Readonly<KeyChallengeV2SigningFacts>;
  continuation?: string;
}>): Uint8Array {
  if (params.locator.length !== ACCOUNT_SIGNING_PUBLIC_KEY_BYTES_V1) {
    throw new Error('Invalid Account signing locator');
  }
  const challenge = KeyChallengeV2SigningFactsSchema.parse(params.challenge);
  return new TextEncoder().encode(createCanonicalJsonSigningInput({
    domain: 'happier:key-challenge-proof:v3',
    proofSuite: params.proofSuite,
    purpose: params.purpose,
    credentialKind: params.credentialKind,
    locator: encodeBase64(params.locator, 'base64url'),
    challenge: params.continuation === undefined ? challenge : { ...challenge, continuation: params.continuation },
  }));
}

function validateContentKeyPair(
  value: Readonly<{
    contentPublicKey?: string;
    contentPublicKeySig?: string;
  }>,
  context: z.core.$RefinementCtx,
): void {
  const hasContentKey = value.contentPublicKey !== undefined;
  const hasContentSignature = value.contentPublicKeySig !== undefined;
  if (hasContentKey !== hasContentSignature) {
    context.addIssue({
      code: "custom",
      message:
        'contentPublicKey and contentPublicKeySig must be provided together',
    });
  }
}

export const KeyChallengeV1AuthRequestSchema = lazyZodSchema(() => z.strictObject({
    // The released route owns its legacy size/error semantics. Keep the old
    // fields wire-compatible here and let that boundary apply its existing
    // limits after parsing.
    publicKey: z.string(),
    challenge: z.string(),
    signature: z.string(),
    contentPublicKey: z.optional(z.string()),
    contentPublicKeySig: z.optional(z.string()),
    expectedAccountId: z.optional(ExpectedAccountIdSchema),
    admission: z.optional(TeamInvitationAccountAdmissionV1Schema),
    termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
  }).check(z.superRefine(validateContentKeyPair)));
export type KeyChallengeV1AuthRequest = z.infer<
  typeof KeyChallengeV1AuthRequestSchema
>;

export const KeyChallengeV2AuthRequestSchema = lazyZodSchema(() => z.strictObject({
    challengeId: ChallengeIdSchema,
    publicKey: z.string(),
    signature: z.string().check(z.maxLength(KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH)),
    proofSuite: KeyChallengeProofSuiteSchema,
    contentPublicKey: z.optional(z.string()),
    contentPublicKeySig: z.optional(z.string()),
    expectedAccountId: z.optional(ExpectedAccountIdSchema),
    admission: z.optional(TeamInvitationAccountAdmissionV1Schema),
    requireExistingAccount: z.optional(z.literal(true)),
    termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
    /** Narrows a Home login to a terminal credential; never widens authority. */
    credentialKind: z.optional(z.literal('terminal')),
  }).check(
    z.superRefine(validateContentKeyPair),
    z.refine(({ proofSuite, signature }) => proofSuite !== 'ml-dsa-65'
      || (signature.length === KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH
        && readCanonicalPaddedBase64DecodedLength(signature) === ACCOUNT_ML_DSA_65_SIGNATURE_BYTES)),
  ));
export type KeyChallengeV2AuthRequest = z.infer<
  typeof KeyChallengeV2AuthRequestSchema
>;

export const KeyChallengeAuthRequestSchema = lazyZodSchema(() => z.union([
  KeyChallengeV1AuthRequestSchema,
  KeyChallengeV2AuthRequestSchema,
]));
export type KeyChallengeAuthRequest = z.infer<
  typeof KeyChallengeAuthRequestSchema
>;

export function isKeyChallengeV2AuthRequest(
  request: KeyChallengeAuthRequest,
): request is KeyChallengeV2AuthRequest {
  return 'challengeId' in request;
}

const EXPECTED_ACCOUNT_KEY_CHALLENGE_SIGNING_DOMAIN_V1 =
  'happier.key-challenge.expected-account.v1';

export function createExpectedAccountKeyChallengeSigningInputV1(
  params: Readonly<{
    challenge: Uint8Array;
    expectedAccountId: string;
  }>,
): Uint8Array {
  const expectedAccountId = ExpectedAccountIdSchema.parse(
    params.expectedAccountId,
  );
  return new TextEncoder().encode(
    createCanonicalJsonSigningInput({
      domain: EXPECTED_ACCOUNT_KEY_CHALLENGE_SIGNING_DOMAIN_V1,
      challenge: encodeBase64(params.challenge, 'base64url'),
      expectedAccountId,
    }),
  );
}
