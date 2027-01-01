import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../../crypto/accountMlDsa65WireSizes.js';
import { decodeCanonicalBase64UrlFixedLength } from '../../../machines/peer/mediation/strictBase64Url.js';

const ACCOUNT_DIRECTORY_KEY_ID_PATTERN = /^[0-9a-f]{64}$/u;

const PublicKeyBase64UrlSchema = lazyZodSchema(() => z.string().check(z.refine(
  (value) => decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null,
  'publicKeyBase64Url must be a canonical base64url ML-DSA-65 public key')));

export const AccountDirectoryCapabilitiesSchema = lazyZodSchema(() => z.object({
  version: z.literal(1),
  homeDirectory: z.boolean(),
  homeEnrollment: z.boolean(),
  deviceApproval: z.optional(z.boolean()),
  homeLoginAssertion: z.strictObject({
    keyId: z.string().check(z.regex(ACCOUNT_DIRECTORY_KEY_ID_PATTERN)),
    publicKeyBase64Url: PublicKeyBase64UrlSchema,
  }),
}));

export type AccountDirectoryCapabilities = z.infer<typeof AccountDirectoryCapabilitiesSchema>;
