import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const AccountEncryptionMigrateRequestBindingDigestV1Schema = lazyZodSchema(() => z
  .string().check(z.regex(/^aemrb1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)));
export type AccountEncryptionMigrateRequestBindingDigestV1 = z.infer<
  typeof AccountEncryptionMigrateRequestBindingDigestV1Schema
>;
