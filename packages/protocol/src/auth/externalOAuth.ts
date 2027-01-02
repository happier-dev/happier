import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH, KeyChallengeProofSuiteSchema, type KeyChallengeContinuationV1 } from './keyChallenge.js';
import { z } from '../zodRuntimePolicy.js';
import { TeamInvitationPostAuthContinuationV1Schema } from '../teams/invitation.js';
import { HostedTermsAcceptanceSchema } from './hostedTermsAcceptance.js';

export const TEAM_OAUTH_INVITATION_HEADER_V1 = 'x-happier-team-invitation';

const ExternalOAuthParamsBaseResponseSchema = z.strictObject({
  url: z.string().check(z.minLength(1)),
  /** Present only when the request opted in and the server bound a desktop app return. */
  desktopAttemptId: z.optional(z.string().check(z.minLength(1))),
});

const AccountDirectoryOAuthParamsResponseSchema =
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalOAuthParamsBaseResponseSchema, {
    purpose: z.literal('account_directory'),
    credentialTarget: z.literal('account_directory'),
    endpointUrl: z.string().check(z.url()),
    endpointServerIdentityId: z.string().check(z.trim(), z.minLength(1)),
    canonicalServerUrl: z.string().check(z.url()),
    expiresAt: z.string().check(z.iso.datetime({ offset: true }), z.maxLength(64)),
  }));

const TeamOAuthParamsResponseSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalOAuthParamsBaseResponseSchema, {
  purpose: z.literal('team_admission'),
  teamId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  admissionReference: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
}));

export const ExternalOAuthParamsResponseSchema = createAnswerReadSchema(z.union([
  AccountDirectoryOAuthParamsResponseSchema,
  TeamOAuthParamsResponseSchema,
  ExternalOAuthParamsBaseResponseSchema,
]));
export type ExternalOAuthParamsResponse = z.infer<typeof ExternalOAuthParamsResponseSchema>;

export const ExternalOAuthErrorResponseSchema = z.strictObject({ error: z.string().check(z.minLength(1)) });
export type ExternalOAuthErrorResponse = z.infer<typeof ExternalOAuthErrorResponseSchema>;

const TeamArtifactCustodyLossCountSchema = z.int().check(z.minimum(0));
const ProviderResetConfirmationSchema = z.union([z.literal('preview'), TeamArtifactCustodyLossCountSchema]);
export type ProviderResetConfirmation = z.infer<typeof ProviderResetConfirmationSchema>;

export const ProviderResetConfirmationRequiredSchema = createAnswerReadSchema(z.strictObject({
  error: z.literal('provider_reset_confirmation_required'),
  teamArtifactCustodyLossCount: TeamArtifactCustodyLossCountSchema,
}));

export const ExternalOAuthFinalizeAuthRequestSchema = z.strictObject({
    pending: z.string().check(z.minLength(1)),
    proof: z.optional(z.string().check(z.minLength(1))),
    reset: z.optional(z.boolean()),
    resetConfirmation: z.optional(ProviderResetConfirmationSchema),
    username: z.optional(z.string().check(z.minLength(1))),
    termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
    publicKey: z.string().check(z.minLength(1)),
    challengeId: z.string().check(z.minLength(1), z.maxLength(128)),
    proofSuite: KeyChallengeProofSuiteSchema,
    signature: z.string().check(z.minLength(1), z.maxLength(KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH)),
    contentPublicKey: z.optional(z.string().check(z.minLength(1))),
    contentPublicKeySig: z.optional(z.string().check(z.minLength(1))),
  }).check(z.superRefine((value, ctx) => {
    if (value.resetConfirmation !== undefined && value.reset !== true) {
      ctx.addIssue({ code: 'custom', message: 'resetConfirmation requires reset' });
    }
    const hasContentKey = typeof value.contentPublicKey === 'string';
    const hasContentSig = typeof value.contentPublicKeySig === 'string';
    if (hasContentKey !== hasContentSig) {
      ctx.addIssue({
        code: "custom",
        message: 'contentPublicKey and contentPublicKeySig must be provided together',
      });
    }
  }));

export type ExternalOAuthFinalizeAuthRequest = z.infer<typeof ExternalOAuthFinalizeAuthRequestSchema>;

export function createExternalOAuthFinalizeContinuationV1(input: Readonly<{
  providerId: string;
  pending: string;
  reset?: boolean;
  resetConfirmation?: ProviderResetConfirmation;
  username?: string;
}>): KeyChallengeContinuationV1 {
  return {
    kind: 'external_oauth_finalize',
    digest: computeCanonicalDomainSeparatedDigest('happier:external-oauth-finalize:v1', [
      createCanonicalJsonSigningInput({
        providerId: input.providerId.trim().toLowerCase(), pending: input.pending.trim(),
        reset: input.reset === true, username: input.username?.trim() ?? '',
        ...(input.resetConfirmation === undefined ? {} : { resetConfirmation: input.resetConfirmation }),
      }),
    ]),
  };
}


export const ExternalOAuthFinalizeAuthSuccessResponseSchema = createAnswerReadSchema(z.strictObject({
    success: z.literal(true),
    token: z.string().check(z.trim(), z.minLength(1)),
    accountCreated: z.optional(z.literal(true)),
    teamInvitationContinuation: z.optional(exactAnswerPart(TeamInvitationPostAuthContinuationV1Schema)),
  }));
export type ExternalOAuthFinalizeAuthSuccessResponse = z.infer<typeof ExternalOAuthFinalizeAuthSuccessResponseSchema>;

export const ExternalOAuthFinalizeConnectRequestSchema = z.strictObject({
    pending: z.string().check(z.minLength(1)),
    username: z.string().check(z.minLength(1)),
  });

export type ExternalOAuthFinalizeConnectRequest = z.infer<typeof ExternalOAuthFinalizeConnectRequestSchema>;

export const ExternalOAuthFinalizeConnectSuccessResponseSchema = createAnswerReadSchema(z.strictObject({
  success: z.literal(true),
  token: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type ExternalOAuthFinalizeConnectSuccessResponse = z.infer<typeof ExternalOAuthFinalizeConnectSuccessResponseSchema>;
