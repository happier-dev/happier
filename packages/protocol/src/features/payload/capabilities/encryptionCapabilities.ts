import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

export const EncryptionStoragePolicySchema = lazyZodSchema(() => z.enum(['required_e2ee', 'optional', 'plaintext_only']));
export type EncryptionStoragePolicy = z.infer<typeof EncryptionStoragePolicySchema>;

/** Typed Home refusal of a Session write or requested Session mode. */
export const EncryptionPolicyRejectionCodeSchema = lazyZodSchema(() => z.enum([
  'session_encryption_mode_mismatch',
  'storage_policy_requires_e2ee',
  'storage_policy_requires_plaintext',
]));
export type EncryptionPolicyRejectionCode = z.infer<typeof EncryptionPolicyRejectionCodeSchema>;

export const AccountEncryptionModeSchema = lazyZodSchema(() => z.enum(['e2ee', 'plain']));
export type AccountEncryptionMode = z.infer<typeof AccountEncryptionModeSchema>;

/** The kinds of Account key material a computer can hold. Every output that reports the kind lists these. */
export const ACCOUNT_ENCRYPTION_MATERIAL_TYPES = ['legacy', 'dataKey', 'rotatedContent'] as const;

export const PlainAccountAtRestPolicySchema = lazyZodSchema(() => z.enum(['none', 'server_sealed']));
export type PlainAccountAtRestPolicy = z.infer<typeof PlainAccountAtRestPolicySchema>;

export const EncryptionCapabilitiesSchema = lazyZodSchema(() => z.object({
  storagePolicy: EncryptionStoragePolicySchema,
  allowAccountOptOut: z.boolean(),
  defaultAccountMode: AccountEncryptionModeSchema,
  plainAccountSettingsAtRest: z._default(z.optional(PlainAccountAtRestPolicySchema), 'server_sealed'),
  // An older Home can omit its credential custody policy.
  plainAccountCredentialsAtRest: z.optional(PlainAccountAtRestPolicySchema),
}));

export type EncryptionCapabilities = z.infer<typeof EncryptionCapabilitiesSchema>;

export const DEFAULT_ENCRYPTION_CAPABILITIES: EncryptionCapabilities = {
  storagePolicy: 'required_e2ee',
  allowAccountOptOut: false,
  defaultAccountMode: 'e2ee',
  plainAccountSettingsAtRest: 'server_sealed',
};
