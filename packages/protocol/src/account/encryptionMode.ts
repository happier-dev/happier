import { answerReader, createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { AccountPqCurrentBindingProofSchema } from '../crypto/accountPqCurrentBindingSchema.js';
import { AccountPqEnrollmentFactsV1Schema, AccountPqEnrollmentKeyFieldsV1Schema } from '../crypto/accountPqEnrollmentSchemasV1.js';
import { QualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';

import { AccountEncryptionModeSchema } from '../features/payload/capabilities/encryptionCapabilities.js';

export const ACCOUNT_MODE_DOWNGRADE_UNVERIFIED = 'account_mode_downgrade_unverified' as const;

/** Sealed by `sealAccountEncryptionOffStatementV1`. */
export const AccountEncryptionOffCiphertextSchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(4096)));

export const RotatedAccountContentCredentialV1Schema = lazyZodSchema(() => z.strictObject({
  contentRoot: z.string().check(z.refine((value) => readCanonicalPaddedBase64DecodedLength(value) === 32)),
  recoveryLocator: z.string().check(z.refine((value) => readCanonicalPaddedBase64DecodedLength(value) === 32)),
}));

export const AccountEncryptionModeResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  mode: AccountEncryptionModeSchema,
  updatedAt: z.number().check(z.int(), z.minimum(0)),
})));

export type AccountEncryptionModeResponse = z.infer<typeof AccountEncryptionModeResponseSchema>;

export const AccountRecipientEnvelopeUnavailableReasonSchema = lazyZodSchema(() => z.enum([
  'plain_account',
  'encryption_setup_required',
  'encryption_inconsistent',
]));
export type AccountRecipientEnvelopeUnavailableReason = z.infer<
  typeof AccountRecipientEnvelopeUnavailableReasonSchema
>;

export const AccountRecipientKeyUnavailableResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  error: z.literal('recipient_key_unavailable'),
  reason: AccountRecipientEnvelopeUnavailableReasonSchema,
})));

// A public projection of the server's Account readiness decision, without binding material.
export const AccountRecipientEnvelopeReadinessSchema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: AccountRecipientEnvelopeUnavailableReasonSchema,
  }),
]));
export type AccountRecipientEnvelopeReadiness = z.infer<typeof AccountRecipientEnvelopeReadinessSchema>;

export const ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 = '/v1/account/encryption/currentness';
export const ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1 = 'seal';
export const ACCOUNT_ENCRYPTION_SEAL_QUERY_V1 = `?recipient=${ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1}`;
export const ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 =
  `${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}${ACCOUNT_ENCRYPTION_SEAL_QUERY_V1}`;

// Fields that restrict clients raise the Account stored-content compatibility header (426).
// Keep writes exact: a field added to this answer alone must not grow requests to older peers.
export const AccountEncryptionCurrentnessResponseSchema = lazyZodSchema(() => z.strictObject({
  mode: AccountEncryptionModeSchema,
  version: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  // Additive presentation-currentness witness. Consumers that use it for
  // privacy must fail closed when an older Home omits it.
  settingsVersion: z.optional(z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER))),
  // Omitted by predecessor Homes. Null is the inactive Account write policy.
  pqEnrollmentAvailable: z.optional(z.literal(true)),
  // A Plain Account that signs in with a recovery key and has no ML-DSA-65 signing key yet.
  signingKeyEnrollmentRequired: z.optional(z.literal(true)),
  accountScopedWriteV2At: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)))),
  accountScopedResealComplete: z.optional(z.literal(true)),
  signingKeyFingerprint: z.nullable(z.string().check(z.minLength(1), z.maxLength(256))),
  contentKeyFingerprint: z.nullable(z.string().check(z.minLength(1), z.maxLength(256))),
  // The stable predecessor fingerprint above still identifies released content.
  // This separately witnesses the current hybrid recipient after a rotation.
  rotatedContentKeyFingerprint: z.optional(z.string().check(z.regex(/^aemk1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u))),
  updatedAt: z.number().check(z.int(), z.minimum(0)),
  // Additive readiness witness: released Homes (and `../0.2`) answer this route
  // without it. Consumers that need readiness fail closed when it is absent
  // rather than rejecting the whole currentness read.
  recipientEnvelopeReadiness: z.optional(AccountRecipientEnvelopeReadinessSchema),
  // The person's sealed choice behind a Plain mode, for their own devices. The Home stores it and can't read it.
  encryptionOffStatement: z.optional(exactAnswerPart(AccountEncryptionOffCiphertextSchema)),
  // The Broker has not received the last change of the signing key: the former key still counts there.
  brokerSignerChangeUndelivered: z.optional(z.literal(true)),
  // Only the authenticated Account's current public binding and independently pinned locator.
  signedXWingRecipient: z.optional(exactAnswerPart(AccountPqCurrentBindingProofSchema)),
  recipientEd25519Pk: z.optional(AccountPqEnrollmentFactsV1Schema.shape.ed25519Pk),
}));

export const accountEncryptionCurrentnessAnswer = answerReader(AccountEncryptionCurrentnessResponseSchema);

export type AccountEncryptionCurrentnessResponse = z.infer<
  typeof AccountEncryptionCurrentnessResponseSchema
>;

export const AccountScopedResealCompletionRequestSchema = lazyZodSchema(() => z.strictObject({
  expectedSettingsVersion: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  accountXWingPk: AccountPqEnrollmentKeyFieldsV1Schema.shape.xWingDraft11Pk,
  credentials: z.array(z.strictObject({
    ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
    revision: ConnectedServiceCredentialRevisionV1Schema,
  })),
}));

export type AccountScopedResealCompletionRequest = z.infer<typeof AccountScopedResealCompletionRequestSchema>;

export const AccountScopedResealCompletionResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  accountScopedResealComplete: z.literal(true),
})));

export const AccountScopedWritePolicyChangedResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  error: z.literal('account_scoped_write_policy_changed'),
  currentness: AccountEncryptionCurrentnessResponseSchema,
})));

export const AccountEncryptionCurrentnessErrorResponseSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal('migration-required'),
  recipientEnvelopeReadiness: z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum(AccountRecipientEnvelopeUnavailableReasonSchema.options.filter((value): value is Exclude<(typeof AccountRecipientEnvelopeUnavailableReasonSchema.options)[number], 'plain_account'> => !(['plain_account'] as readonly string[]).includes(value))),
  }),
}));
export type AccountEncryptionCurrentnessErrorResponse = z.infer<
  typeof AccountEncryptionCurrentnessErrorResponseSchema
>;
