import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

export const EncryptionStoragePolicySchema = lazyZodSchema(() => z.enum(['required_e2ee', 'optional', 'plaintext_only']));
export type EncryptionStoragePolicy = z.infer<typeof EncryptionStoragePolicySchema>;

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
  plainAccountCredentialsAtRest: z._default(z.optional(PlainAccountAtRestPolicySchema), 'server_sealed'),
}));

export type EncryptionCapabilities = z.infer<typeof EncryptionCapabilitiesSchema>;

export const DEFAULT_ENCRYPTION_CAPABILITIES: EncryptionCapabilities = {
  storagePolicy: 'required_e2ee',
  allowAccountOptOut: false,
  defaultAccountMode: 'e2ee',
  plainAccountSettingsAtRest: 'server_sealed',
  plainAccountCredentialsAtRest: 'server_sealed',
};
