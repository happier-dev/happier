import { RequesterAccountKeyProofV1Schema } from '../crypto/accountKeyProofCreationV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** `show` answers the phrase; `saved` is the person's word that they kept it, so a window closed by accident marks nothing. */
export const DeploymentVaultRecoveryRequestV1Schema = lazyZodSchema(() => z.strictObject({
  intent: z.enum(['status', 'show', 'saved']),
  accountKeyProof: z.optional(RequesterAccountKeyProofV1Schema),
}));
export type DeploymentVaultRecoveryRequestV1 = z.infer<typeof DeploymentVaultRecoveryRequestV1Schema>;

export const DeploymentVaultRecoveryResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('status'),
    /** `none`: this Machine holds no Vault key yet, so it has made no Vault backup. */
    phrase: z.enum(['none', 'notSaved', 'saved']),
    /** Whether `show` would answer on the path this request came by. */
    showable: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('phrase'), phrase: z.string() }),
  /** `phrase_unavailable`: this Machine has no key, or its key opens no backup in the Account's Vault. */
  z.strictObject({ kind: z.literal('refused'),
    reason: z.enum(['access_removed', 'confidential_path_unavailable', 'phrase_unavailable']) }),
]));
export type DeploymentVaultRecoveryResultV1 = z.infer<typeof DeploymentVaultRecoveryResultV1Schema>;
