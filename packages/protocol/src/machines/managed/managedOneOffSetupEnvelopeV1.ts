import { isAccountScopedBlobCiphertextForKind } from '../../crypto/accountScopedCipherEnvelope.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const MANAGED_ONE_OFF_SETUP_CIPHER_KIND_V1 = 'account_managed_one_off_setup';

export const ManagedOneOffSetupContentV1Schema = lazyZodSchema(() => z.strictObject({
    t: z.literal('encrypted'),
    c: z.string().check(z.refine((ciphertext) => isAccountScopedBlobCiphertextForKind({
        kind: MANAGED_ONE_OFF_SETUP_CIPHER_KIND_V1,
        ciphertext,
    }))),
}));

export type ManagedOneOffSetupContentV1 = z.output<typeof ManagedOneOffSetupContentV1Schema>;
