import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { LinkedIdentityManagementReasonV1Schema } from '../account/profile.js';
import { AccountExternalAuthProofV1Schema } from './accountExternalAuthProof.js';
import {
  normalizeVerifiedEmail,
  VERIFIED_EMAIL_MAX_SCALARS,
} from './verifiedEmail.js';
import {
  AccountPasswordCredentialV1Schema,
  E2eeAccountPasswordCredentialV1Schema,
  PlainAccountPasswordCredentialV1Schema,
  PasswordDerivedAuthenticationKeyV1Schema,
  PasswordEnvelopeKdfV1Schema,
  PasswordSignInKeyMaterialV1Schema,
} from './accountPasswordCredential.js';
import {
  PasswordMutationChallengeProofV1Schema,
  PasswordMutationChallengeV1Schema,
} from './passwordMutationChallenge.js';
import { NativeAuthOneTimeBearerV1Schema } from './nativeAuthOneTimeOperation.js';

export const AccountIdentityConnectActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  provider: z.literal('mtls'),
  intent: z.enum(['connect', 'replace']),
}));
export const AccountMtlsIdentityConnectChallengeV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  success: z.literal(true),
  pending: z.string().check(z.minLength(1)),
  intent: AccountIdentityConnectActionInputV1Schema.shape.intent,
  identity: z.strictObject({ displayName: z.nullable(z.string()) }),
})));
export const AccountIdentityConnectActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  connected: z.literal(true),
}));
export const ACCOUNT_IDENTITY_DISCONNECT_PATH_V1 = '/v1/connect/external/:provider' as const;

export const AccountIdentityDisconnectActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  provider: z.literal('mtls'),
}));
export const AccountIdentityDisconnectActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  success: z.literal(true),
}));
export const AccountIdentityDisconnectRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal('identity-management-denied'),
  reason: LinkedIdentityManagementReasonV1Schema,
}));

export const ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1 =
  '/v1/auth/password/mutation/challenge' as const;
export const NATIVE_AUTH_PASSWORD_RESET_SUBMIT_PATH_V1 =
  '/v1/auth/password/reset/submit' as const;
export const ACCOUNT_SECURITY_PATH_V1 = '/v1/account/security' as const;
export const ACCOUNT_PASSWORD_ENROLL_PATH_V1 =
  '/v1/account/password/enroll' as const;
export const ACCOUNT_PASSWORD_ENROLL_EMAIL_REQUEST_PATH_V1 =
  '/v1/account/password/enroll/email/request' as const;
export const ACCOUNT_PASSWORD_CHANGE_PATH_V1 =
  '/v1/account/password/change' as const;
export const ACCOUNT_PASSWORD_REMOVE_PATH_V1 =
  '/v1/account/password/remove' as const;
export const ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1 =
  '/v1/account/email/change/request' as const;
export const ACCOUNT_EMAIL_CHANGE_PATH_V1 = '/v1/account/email/change' as const;

const CredentialRevisionV1Schema = lazyZodSchema(() =>
  z.number().check(z.int(), z.minimum(1), z.maximum(2_147_483_647)),
);
const VerifiedEmailWireV1Schema = lazyZodSchema(() =>
  z.string().check(
    z.maxLength(VERIFIED_EMAIL_MAX_SCALARS * 2),
    z.refine((value) => normalizeVerifiedEmail(value) !== null, {
      message: 'invalid email address',
    }),
  ),
);
const NormalizedEmailWireV1Schema = lazyZodSchema(() =>
  z.string().check(
    z.maxLength(VERIFIED_EMAIL_MAX_SCALARS * 2),
    z.refine(
      (value) => normalizeVerifiedEmail(value)?.normalizedEmail === value,
      { message: 'email must already be normalized' },
    ),
  ),
);
const TransitionRequestDigestWireV1Schema = lazyZodSchema(() =>
  z.string().check(z.regex(/^aemrb1_[A-Za-z0-9_-]{43}$/)),
);

/** Only readers that opt in get the advisory encryption-off preview. */
export const ACCOUNT_SECURITY_ENCRYPTION_OFF_PREVIEW_PURPOSE_V1 = 'account-security:encryption-off-preview';

/** Older strict readers retain the existing Account Security response. */
export const ACCOUNT_SECURITY_RECOVERY_ROTATION_ACCEPT_V1 = 'application/json; happier-recovery-rotation=1';

export const AccountSecurityGetRequestV1Schema = lazyZodSchema(() =>
  z.strictObject({}),
);
/** Device-local historical custody; no caller-selected Account or credential material. */
export const AccountHistoricalEncryptionKeyForgetInputV1Schema = lazyZodSchema(
  () => z.strictObject({}),
);
export const AccountHistoricalEncryptionKeyForgetResultV1Schema = createAnswerReadSchema(lazyZodSchema(
  () =>
    z.strictObject({
      status: z.enum(['forgotten', 'nothing_retained', 'cancelled']),
    }),
));
export type AccountHistoricalEncryptionKeyForgetResultV1 = z.infer<
  typeof AccountHistoricalEncryptionKeyForgetResultV1Schema
>;
/** Client-custody recovery rewrites templates individually and never discards key material. */
export const AccountEncryptionAutomationTemplatesRecoverInputV1Schema =
  lazyZodSchema(() => z.strictObject({}));
export const AccountEncryptionAutomationTemplatesRecoverResultV1Schema =
  createAnswerReadSchema(lazyZodSchema(() =>
    z.strictObject({
      templates: z.array(
        z.strictObject({
          automationId: z.string().check(z.minLength(1)),
          status: z.enum([
            'recovered',
            'already_plain',
            'retained_e2ee',
            'locked',
            'conflict',
          ]),
        }),
      ),
    }),
  ));
export type AccountEncryptionAutomationTemplatesRecoverResultV1 = z.infer<
  typeof AccountEncryptionAutomationTemplatesRecoverResultV1Schema
>;
export const AccountSecurityGetResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    recoveryKeyRotation: z.optional(z.literal('available')),
    encryptionOffSignInWarning: z.optional(z.string()),
    encryptionMode: z.enum(['plain', 'e2ee']),
    nativeEmail: z.nullable(z.string()),
    password: z.discriminatedUnion('status', [
      z.strictObject({
        status: z.literal('enrolled'),
        revision: CredentialRevisionV1Schema,
        // Present for Plain Accounts, whose current password is proven with the derived key.
        kdf: z.optional(exactAnswerPart(PasswordEnvelopeKdfV1Schema)),
      }),
      z.strictObject({ status: z.literal('not_enrolled'), revision: z.null() }),
    ]),
  }),
));
export type AccountSecurityGetResponseV1 = z.infer<
  typeof AccountSecurityGetResponseV1Schema
>;

export const AccountPasswordEnrollRequestV1Schema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      v: z.literal(1),
      kind: z.literal('plain'),
      email: VerifiedEmailWireV1Schema,
      targetCredential: PlainAccountPasswordCredentialV1Schema,
      verificationToken: z.optional(NativeAuthOneTimeBearerV1Schema),
      reauthentication: z.union([
        AccountExternalAuthProofV1Schema,
        PasswordMutationChallengeProofV1Schema,
      ]),
    }),
    z.strictObject({
      v: z.literal(1),
      kind: z.literal('e2ee'),
      email: VerifiedEmailWireV1Schema,
      targetCredential: E2eeAccountPasswordCredentialV1Schema,
      verificationToken: z.optional(NativeAuthOneTimeBearerV1Schema),
      proof: PasswordMutationChallengeProofV1Schema,
    }),
  ]),
);

export const AccountPasswordChangeRequestV1Schema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      v: z.literal(1),
      kind: z.literal('plain'),
      expectedCredentialRevision: CredentialRevisionV1Schema,
      currentAuthKey: PasswordDerivedAuthenticationKeyV1Schema,
      newPasswordKey: PasswordSignInKeyMaterialV1Schema,
    }),
    z.strictObject({
      v: z.literal(1),
      kind: z.literal('e2ee'),
      action: z.enum(['change', 'recover']),
      expectedCredentialRevision: CredentialRevisionV1Schema,
      targetCredential: E2eeAccountPasswordCredentialV1Schema,
      proof: PasswordMutationChallengeProofV1Schema,
    }),
  ]),
);

export const AccountPasswordRemoveRequestV1Schema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      v: z.literal(1),
      kind: z.literal('plain'),
      expectedCredentialRevision: CredentialRevisionV1Schema,
      currentAuthKey: PasswordDerivedAuthenticationKeyV1Schema,
    }),
    z.strictObject({
      v: z.literal(1),
      kind: z.literal('e2ee'),
      expectedCredentialRevision: CredentialRevisionV1Schema,
      proof: PasswordMutationChallengeProofV1Schema,
    }),
  ]),
);

export const AccountEmailChangeRequestV1Schema = lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    email: VerifiedEmailWireV1Schema,
  }),
);

export const AccountPasswordEnrollEmailRequestV1Schema = lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    email: VerifiedEmailWireV1Schema,
    // Optional device capability hint for mail admission. The mutation still requires proof.
    accountKeyAvailable: z.optional(z.literal(false)),
  }),
);

export const AccountEmailChangeCompleteRequestV1Schema = lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    verificationToken: NativeAuthOneTimeBearerV1Schema,
  }),
);

export const PlainPasswordResetSubmitRequestV1Schema = lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    token: NativeAuthOneTimeBearerV1Schema,
    ...PasswordSignInKeyMaterialV1Schema.shape,
  }),
);

export const PlainPasswordResetSubmitResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    status: z.literal('password_reset'),
  }),
));

export const PasswordMutationPreparationRequestV1Schema = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      v: z.literal(1),
      action: z.literal('remove'),
      expectedCredentialRevision: CredentialRevisionV1Schema,
      normalizedNativeEmail: z.nullable(NormalizedEmailWireV1Schema),
    }),
    z.strictObject({
      v: z.literal(1),
      action: z.enum(['connect', 'change', 'recover']),
      expectedCredentialRevision: z.nullable(CredentialRevisionV1Schema),
      normalizedNativeEmail: z.nullable(NormalizedEmailWireV1Schema),
      newPasswordKey: PasswordSignInKeyMaterialV1Schema,
      transitionRequestDigest: z.optional(TransitionRequestDigestWireV1Schema),
    }),
    z.strictObject({
      v: z.literal(1),
      action: z.enum(['connect', 'change', 'recover']),
      expectedCredentialRevision: z.nullable(CredentialRevisionV1Schema),
      normalizedNativeEmail: z.nullable(NormalizedEmailWireV1Schema),
      newE2eePassword: z.strictObject({
        envelope: E2eeAccountPasswordCredentialV1Schema.shape.envelope,
        authKey: PasswordDerivedAuthenticationKeyV1Schema,
      }),
      transitionRequestDigest: z.optional(TransitionRequestDigestWireV1Schema),
    }),
  ]),
);

export const PasswordMutationPreparationResponseV1Schema = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      targetCredential: AccountPasswordCredentialV1Schema,
      challenge: z.optional(PasswordMutationChallengeV1Schema),
      proofSuite: z.optional(z.literal('ml-dsa-65')),
    }),
    z.strictObject({
      challenge: PasswordMutationChallengeV1Schema,
      proofSuite: z.optional(z.literal('ml-dsa-65')),
    }),
  ]),
);

export const AccountPasswordMutationResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    status: z.enum(['enrolled', 'updated', 'removed']),
  }),
));

export const AccountEmailChangeRequestResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  z.strictObject({
    v: z.literal(1),
    status: z.literal('verification_sent'),
  }),
));

export const AccountSecurityServerErrorV1Schema = lazyZodSchema(() =>
  z.strictObject({
    error: z.enum([
      'invalid_request',
      'authentication_failed',
      'credential_revision_conflict',
      'credential_inconsistent',
      'last_login_method',
      'challenge_unavailable',
      'verification_invalid',
      'identity_changed',
      'reauthentication_required',
      'conflict',
      'unavailable',
      'email_delivery_unavailable',
      'password_hash_overloaded',
      'not_found',
      'present_user_required',
      'method_not_available',
      'invalid_reset',
      'account-disabled',
    ]),
  }),
);

/**
 * Complete strict error surface for the authenticated route boundary. The
 * provider-qualified arm is emitted by canonical login eligibility before an
 * Account Security handler runs; keeping it here prevents route-local loose
 * objects while preserving that provider recovery hint.
 */
export const AccountSecurityRouteErrorV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  z.union([
    AccountSecurityServerErrorV1Schema,
    z.strictObject({
      error: z.enum(['invalid_token', 'not-eligible', 'upstream_error']),
    }),
    z.strictObject({
      error: z.literal('provider-required'),
      provider: z.string().check(z.minLength(1)),
    }),
  ]),
));

export type AccountPasswordEnrollRequestV1 = z.infer<
  typeof AccountPasswordEnrollRequestV1Schema
>;
export type AccountPasswordEnrollEmailRequestV1 = z.infer<
  typeof AccountPasswordEnrollEmailRequestV1Schema
>;
export type AccountPasswordChangeRequestV1 = z.infer<
  typeof AccountPasswordChangeRequestV1Schema
>;
export type AccountPasswordRemoveRequestV1 = z.infer<
  typeof AccountPasswordRemoveRequestV1Schema
>;
export type PasswordMutationPreparationRequestV1 = z.infer<
  typeof PasswordMutationPreparationRequestV1Schema
>;
export type AccountEmailChangeRequestV1 = z.infer<
  typeof AccountEmailChangeRequestV1Schema
>;
export type AccountEmailChangeRequestResponseV1 = z.infer<
  typeof AccountEmailChangeRequestResponseV1Schema
>;
export type AccountPasswordMutationResponseV1 = z.infer<
  typeof AccountPasswordMutationResponseV1Schema
>;
export type AccountSecurityRouteErrorV1 = z.infer<
  typeof AccountSecurityRouteErrorV1Schema
>;
